import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Language, Parser } from 'web-tree-sitter'
import { useCppInterpreter } from '../../runtime'

let parser: Parser

beforeAll(async () => {
  await Parser.init()
  parser = new Parser()
  parser.setLanguage(await Language.load('src/languages/cpp/assets/grammar.wasm'))
})

afterAll(() => parser.delete())

function run(code: string) {
  const tree = parser.parse(code)!
  try {
    expect(tree.rootNode.hasError).toBe(false)
    const cpp = useCppInterpreter(tree)
    cpp.init()
    for (let i = 0; cpp.isActive && i < 1000; i++)
      cpp.step()
    expect(cpp.isActive).toBe(false)
    return cpp.context.stdout
  }
  finally {
    tree.delete()
  }
}

describe('c++ output', () => {
  it('copies grouped and concatenated strings into writable arrays with a trailing zero', () => {
    expect(run(`int main() {
      char s[] = (/* opening */ ("he" "llo") /* closing */);
      char t[6] = ("hi");
      s[0] = 'H';
      cout << s << ' ' << t << ' ' << (s[5] + t[5]);
    }`)).toBe('Hello hi 0')
    expect(() => run('int main() { char s[2] = ("hi"); }')).toThrow(/too long/i)
  })

  it('ends an octal escape at the first non-octal digit', () => {
    expect(run(String.raw`int main() {
      char s[] = "x\09";
      cout << s[2] << "\418" << "\1019";
    }`)).toBe('9!8A9')
  })

  it.for(['static int n = 0;', 'const int n = 1;', 'volatile int n;', 'char * const p = "ok";'])(
    'rejects unsupported qualifiers in %s',
    declaration => expect(() => run(`int main() { ${declaration} }`)).toThrow(/unsupported/i),
  )

  it('checks const char pointer access without freezing a writable array', () => {
    expect(run(`int main() {
      char s[] = "abc";
      const char *p = s;
      s[1] = 'B';
      cout << p;
    }`)).toBe('aBc')
    expect(() => run(`int main() { char s[] = "abc"; const char *p = s; p[0] = 'x'; }`)).toThrow(/const|read-only/i)
    expect(() => run(`int main() { char s[] = "abc"; const char *p = s; ++*p; }`)).toThrow(/const|read-only/i)
  })

  it('sizes character and integer arrays using the same integer literals', () => {
    expect(run(`int main() {
      int a[010u], x = 7, y = x;
      char s[010u] = ("ok");
      a[7] = 42;
      cout << a[7] << ' ' << y << ' ' << s << ' ' << 010u;
    }`)).toBe('42 7 ok 8')
    expect(() => run('int main() { int a[010u]; a[8] = 42; }')).toThrow(/bounds/i)
  })

  it.for(['', '0', '-1', '2.5', '2.0', 'n', '1e99', '99999999999999999999'])('rejects an invalid fixed bound [%s]', (bound) => {
    expect(() => run(`int main() { int n = 2; int a[${bound}]; }`)).toThrow(/array bound/i)
  })

  it('inserts characters, numbers, booleans and both forms of endl in order', () => {
    expect(run(String.raw`
      #include <iostream>
      using namespace std;
      int main() {
        int x = 42;
        float f = 0.1f;
        double d = 3.14159265;
        cout << "x = " << x << endl;
        std::cout << f << ' ' << d << ' ' << true << false << std::endl;
      }
    `)).toBe('x = 42\n0.1 3.14159 10\n')
  })

  it('converts logical results to bool and runs each required operand once', () => {
    expect(run(`
      int main() {
        int n = 0;
        cout << (2 || ++n) << (0 && ++n) << (0 || ++n) << (3 && ++n) << ' ' << n;
      }
    `)).toBe('1011 2')
  })

  it('counts elements when subtracting from a one-past-the-end pointer', () => {
    expect(run(`
      int main() {
        int values[3];
        int count = (values + 3) - values;
        printf("%d", count);
      }
    `)).toBe('3')
  })

  it.for(['a', 'p'])('forms the address of the end of %s without reading an expired neighbor', (base) => {
    expect(run(`int main() {
      int a[2];
      { int neighbor = 9; }
      int *p = a;
      int i = 2;
      int *end = &(${base}[i++]);
      end[-1] = 7;
      cout << a[1] << i << (end - a);
    }`)).toBe('732')
  })

  it('reads the base before the subscript changes the pointer', () => {
    expect(run(`int main() {
      int a[2];
      int *p = a;
      p[(++p) - a] = 7;
      cout << a[1] << (p - a);
    }`)).toBe('71')
  })

  it('keeps subscripts and string scans within the original array', () => {
    expect(() => run('int main() { int a[2]; int n = 97; int *p = a; cout << p[2]; }')).toThrow(/bounds/i)
    expect(() => run('int main() { int a[2]; int *p = a; int *end = &p[3]; }')).toThrow(/bounds/i)
    expect(() => run('int main() { char a[] = "a"; char b[] = "b"; char *p = a + 2; cout << p; }')).toThrow(/bounds/i)
  })

  it('updates array bounds with the pointer value across calls and reassignment', () => {
    expect(run(`int last(int *end) { return *--end; }
    int main() {
      int a[2];
      a[1] = 7;
      int n = 8;
      int *p = a;
      p += 2;
      cout << last(p) << (p - a);
      p = &n;
      cout << *p;
    }`)).toBe('728')
  })

  it('preserves const access through grouped pointer updates and end pointers', () => {
    expect(() => run(`int main() {
      char a[] = "hi";
      const char *p = a;
      const char *end = &p[3];
      (++(end[-1]));
    }`)).toThrow(/const char/)
  })

  it('promotes boolean indices on arrays and pointers without repeating side effects', () => {
    expect(run(`
      int main() {
        int a[2], calls = 0;
        int *p = a;
        a[false] = 3;
        a[1 && ++calls] = 7;
        cout << p[0 || 9] << ' ' << a[0 && ++calls] << ' ' << calls;
      }
    `)).toBe('7 3 1')
  })

  it('uses boolean displacements in both directions of pointer arithmetic', () => {
    expect(run(`
      int main() {
        int a[2];
        a[0] = 3;
        a[1] = 7;
        int *p = a;
        cout << *(p + (1 && 1)) << *((0 || 9) + a);
        p += (1 && 1);
        cout << *p << *(p - true);
        p -= (false || true);
        cout << *p << *(p + false);
      }
    `)).toBe('777333')
  })

  it('keeps the pointee size and const access when a boolean advances a pointer', () => {
    expect(run(`
      struct Pair { int x; int y; };
      int main() {
        Pair pairs[2];
        pairs[1].x = 9;
        Pair *p = pairs;
        p += true;
        cout << p->x << ' ' << (p - pairs);
      }
    `)).toBe('9 1')
    expect(() => run(`int main() {
      char word[] = "ab";
      const char *p = word;
      p += true;
      p[false] = 'x';
    }`)).toThrow(/const char/)
  })

  it('moves by whole structs when indexing or updating a pointer', () => {
    expect(run(`
      struct Point { int x; int y; };
      int main() {
        Point points[3];
        Point *p = points;
        p[1].x = 17;
        p++;
        p->y = 23;
        p += 2;
        --p;
        p->x = 42;
        printf("%d %d %d", points[1].x, points[1].y, points[2].x);
      }
    `)).toBe('17 23 42')
  })

  it('advances a matrix by rows and a row pointer by scalars', () => {
    expect(run(`
      int main() {
        int grid[2][3];
        grid[0][2] = 3;
        grid[1][1] = 9;
        int *row = *(1 + grid);
        printf("%d", row[1]);
      }
    `)).toBe('9')
  })

  it('uses pointer addresses in negation and skips guarded null dereferences', () => {
    expect(run(`
      int main() {
        int x = 7;
        int *p = nullptr;
        cout << !p << (!p || *p) << (p && *p) << (!nullptr) << ' ';
        p = &x;
        cout << !p << (p && *p) << (p != 0);
      }
    `)).toBe('1101 011')
  })

  it('promotes bool for arithmetic comparisons and recognizes null pointer constants', () => {
    expect(run(`
      int main() {
        int *p = nullptr;
        cout << (true == 1) << (0 != false) << (true == 2) << (p == 0) << (nullptr == p);
      }
    `)).toBe('10011')
  })

  it('converts pointers at bool declarations, calls, returns and stores', () => {
    expect(run(`
      bool present(int *ptr) { return ptr; }
      bool enabled(bool flag) { return flag; }
      int main() {
        int x = 7;
        int *p = nullptr;
        bool a = p;
        bool b = &x;
        bool c = true;
        cout << a << b << present(p) << present(&x) << enabled(p) << ' ' << (c /= 2);
        cout << ' ' << (a = &x) << (a = p);
      }
    `)).toBe('01010 0 10')
  })

  it('decodes escapes and adjacent strings, stopping strings but not characters at NUL', () => {
    expect(run(String.raw`
      int main() {
        cout << "a\"b\\" /* join */ "\n\t\r" << "c\0d" << '\0' << '\'' << '\\';
        printf(" %s" "!", "hello" " world\0ignored");
      }
    `)).toBe('a"b\\\n\t\rc\0\'\\ hello world!')
  })

  it('drops the sign of integer zero before conversion and keeps floating negative zero', () => {
    expect(run(`
      int main() {
        int z = 0;
        double a = -0, b = -z, c = z * -2;
        printf("%.1f %.1f %.1f %.1f %.1f", a, b, c, z * -2.0, -0.0);
        cout << ' ' << (-z * -2.0f) << ' ' << -0.f;
      }
    `)).toBe('0.0 0.0 0.0 -0.0 -0.0 -0 -0')
  })

  it('distinguishes integer and floating-point precision for large and small numbers', () => {
    expect(run(`
      int main() {
        double d = 1000000.0;
        ::std::cout << 1000000 << ' ' << d << ' ' << (d + 1) << ' ' << 1e-5 << ::std::endl;
      }
    `)).toBe('1000000 1e+06 1e+06 1e-05\n')
  })

  it('truncates integer quotients toward zero and keeps the dividend sign for remainders', () => {
    expect(run(`
      int main() {
        int x = -7, y = -7;
        cout << 7 / -3 << ' ' << 7 % -3 << ' ' << -1 / 2 << endl;
        cout << (x /= 3) << ' ' << x << ' ' << (y %= 3) << ' ' << y << endl;
        printf("%d", (7 / 3) * 3);
      }
    `)).toBe('-2 1 0\n-2 -2 -1 -1\n6')
  })

  it('uses the operand types for division even when the values are whole numbers', () => {
    expect(run(`
      int main() {
        double x = 7, a = 7 / 2;
        float y = 2;
        double b = 7 / y;
        cout << a << ' ' << b << ' ' << (x + 0) / 2 << ' ' << (x /= 2) << endl;
        cout << 1.0 / 0 << ' ' << 1 / 0.0 << ' ' << (y /= 0);
      }
    `)).toBe('3 3.5 3.5 3.5\ninf inf inf')
  })

  it('converts a mixed quotient back to the compound assignment target', () => {
    expect(run(`
      int main() {
        int n = 7;
        bool flag = true;
        cout << (n /= 2.0) << ' ' << n << ' ' << (flag /= 2.0) << ' ' << flag;
      }
    `)).toBe('3 3 1 1')
  })

  it('divides by the integer stored by an assignment', () => {
    expect(run('int main() { int d; cout << 7 / (d = 2.5); }')).toBe('3')
  })

  it('reports division by zero when an assigned divisor converts to zero', () => {
    expect(() => run('int main() { int d; cout << 7 / (d = 0.5); }')).toThrow('Integer division by zero')
  })

  it('converts scalar returns before the caller uses the value', () => {
    expect(run(`
      int whole(double x) { return x; }
      char letter(int n) { return n; }
      float compact(double x) { return x; }
      double portion(bool a) { return a; }
      int main() {
        cout << whole(3.75) << ' ' << whole(-3.75) << ' ' << 12 / whole(3.75) << endl;
        cout << letter(65) << ' ' << (letter(321) + 1) << ' ' << (letter(-2) + 2) << endl;
        cout << (compact(16777217) - 16777216) << ' ' << (portion(true) / 2) << endl;
      }
    `)).toBe('3 -3 4\nA 66 0\n0 0.5\n')
  })

  it('promotes a conditional character unless both alternatives are characters', () => {
    expect(run(`
      char letter(int n) { return n; }
      int main() {
        int n = 42;
        cout << (true ? 'A' : n++) << ' ' << (false ? ++n : 'B') << ' ' << n << endl;
        cout << (false ? 'A' : 'B') << ' ' << (true ? 'a' : false) << ' ' << (false ? !n : 'Z') << endl;
        cout << (true ? 'D' : n + 'a') << ' ' << (false ? -'a' : 'E') << ' ' << (true ? 'Z' : false ? '0' : 5) << endl;
        char letters[] = "XY";
        int i = 0;
        cout << (true ? letters[i++] : letter(70)) << ' ' << (false ? letters[i++] : 'B') << ' ' << i;
      }
    `)).toBe('65 66 42\nB 97 90\n68 69 90\nX B 1')
  })

  it('preserves character output when either alternative reads a string literal', () => {
    expect(run(`
      int main() {
        for (int i = 0; i < 2; ++i)
          cout << (i == 0 ? "ABC"[i] : "abc"[i]);
        cout << (true ? 'C' : *"D") << (false ? "E" "F"[1] : 'G');
        cout << ' ' << (true ? 'A' : "B"[0] + 1);
      }
    `)).toBe('AbCG 65')
  })

  it('keeps wide integer literals intact until a conditional is stored', () => {
    expect(run(`
      int main() {
        cout << ((true ? 4294967295u : 1u) > 0) << ' ';
        cout << ((false ? 0u : 2147483648u) / 2u) << ' ';
        cout << (true ? (false ? 1L : 2147483648L) : 0L) << ' ';
        char c = true ? 321 : 0;
        cout << c;
      }
    `)).toBe('1 1073741824 2147483648 A')
  })

  it('uses the skipped pointer type for a null constant without calling the skipped function', () => {
    expect(run(`
      int calls = 0;
      void *other() { ++calls; return nullptr; }
      int main() {
        void *p = nullptr;
        printf("%p %p %p", true ? 0 : p, false ? p : (0u), true ? 0 : other());
        cout << ' ' << calls;
      }
    `)).toBe('0x0 0x0 0x0 0')
  })

  it('carries the pointer type through nested choices and array decay', () => {
    expect(run(`
      int main() {
        int a[3];
        int *p = a;
        cout << (true ? 0 : a) << ' ' << (false ? p + 1 : 0);
        cout << ' ' << ((true ? 0 : (false ? nullptr : p)) == nullptr);
      }
    `)).toBe('0x0 0x0 1')
    expect(() => run('int main() { int *p; cout << *(true ? nullptr : p); }'))
      .toThrow('Null pointer dereference')
  })

  it('rounds the selected integer to the common floating type before arithmetic', () => {
    expect(run(`
      int main() {
        cout << ((true ? 16777217 : 0.f) - 16777216) << ' ' << ((false ? 0.0 : 16777217) - 16777216);
      }
    `)).toBe('0 1')
  })

  it('returns the stored value of a prefix update and the old value of a postfix update', () => {
    expect(run(`
      int main() {
        char c = 127;
        int low = ++c;
        int high = --c;
        cout << low << ' ' << high << ' ' << (c++ + 0) << ' ' << (c + 0) << endl;
        float f = 16777216.0f;
        double n = ++f;
        cout << (n - f) << ' ';
        float g = -0.3f;
        double m = --g;
        cout << (m - g);
      }
    `)).toBe('-128 127 127 -128\n0 0')
  })

  it('uses single precision for float operands and promotes to double when required', () => {
    expect(run(String.raw`
      int main() {
        float f = 16777216.0f;
        int n = 16777217;
        cout << (n == f) << (f < n) << (n != f) << ' ' << (n - f) << ' ' << (n * 3.0f - 50331648) << endl;
        cout << (f + 1 - f) << ' ' << (1.0 + f - f) << ' ' << (f + 1.0 - f) << ' ' << (n / 1.0f - f) << endl;
        n -= f;
        cout << n << ' ' << (f + 3.0f - f) << ' ' << ((0.5 + f) - f) << endl;
      }
    `)).toBe('100 0 0\n0 1 1 0\n0 4 0.5\n')
  })

  it('rounds halfway cases to even without losing nearby non-ties', () => {
    expect(run(String.raw`
      int main() {
        cout << 5033165.0 << ' ' << 5033175.0 << ' ' << 123456.5 << ' ' << -12.03125 << endl;
        cout << 1.234565 << ' ' << 1.234575 << ' ' << 1.234585 << ' ' << 1.234595 << endl;
      }
    `)).toBe('5.03316e+06 5.03318e+06 123456 -12.0312\n1.23456 1.23457 1.23459 1.2346\n')
  })

  it('rounds fixed point output to even and preserves negative zero', () => {
    expect(run(String.raw`
      int main() {
        printf("%.0f %.0f %.2f %.2f %.2f %.3f %.2f\n", 2.5, 3.5, 1.125, 1.375, 2.675, -0.0, -1.125);
      }
    `)).toBe('2 4 1.12 1.38 2.67 -0.000 -1.12\n')
  })

  it('promotes a conditional divisor without running the skipped branch', () => {
    expect(run(`
      double other() { cout << "called"; return 2; }
      int main() {
        double d = 2, *p = nullptr;
        cout << 7 / (true ? 2 : 2.0) << ' ' << 7 / (false ? other() : 2) << ' ';
        cout << 7 / (true ? 2 : d++) << ' ' << d << ' ' << 7 / (true ? 0 : *p);
      }
    `)).toBe('3.5 3.5 3.5 2 inf')
  })

  it('distinguishes pointer differences from offsets in skipped conditional arms', () => {
    expect(run(`
      int main() {
        int a[2], i = 1;
        double b[2];
        cout << 7 / (true ? 2 : (&a[1] - &a[0]) + 1.0) << ' ';
        cout << 7 / (false ? (&b[i++] - b) + 1.0 : 2) << ' ';
        cout << 7 / (true ? 2 : *(&b[1] - 1)) << ' ' << i;
      }
    `)).toBe('3.5 3.5 3.5 1')
  })

  it('distinguishes a floating field from a comparison on that field', () => {
    expect(run(`
      struct Item { double value; };
      int main() {
        Item a[1];
        int i = 1;
        cout << 7 / (true ? 2 : a[i++].value) << ' ' << i << ' ';
        cout << 7 / (true ? 2 : a[0].value > 0.0);
      }
    `)).toBe('3.5 1 3')
  })

  it.for(['/', '%', '/=', '%='])('rejects an unrepresentable signed quotient for %s', (op) => {
    expect(() => run(`int main() { int n = -2147483648; n ${op} -1; }`)).toThrow(/overflow/i)
  })

  it('skips zero divisors in short-circuited operands and evaluates other operands once', () => {
    expect(run(`
      int main() {
        int n = 7, i = 2;
        cout << (false && n / 0) << (true || (n %= 0)) << ' ' << n / i++ << ' ' << i;
      }
    `)).toBe('01 3 3')
  })

  it('preserves integer shifts and respects locally declared names', () => {
    expect(run(`
      int main() {
        int cout = 2, endl = 3;
        int x = cout << 1 << 2;
        std::cout << x << ' ' << (1 << endl) << ' ' << endl;
      }
    `)).toBe('16 8 3')
  })

  it('evaluates character operands once and promotes arithmetic to numbers', () => {
    expect(run(`
      struct Pair { char first; };
      char letter() { return 'Z'; }
      int main() {
        Pair p;
        p.first = 'A';
        char a[2];
        a[0] = 'B';
        int i = 0;
        char *pc = &p.first;
        cout << (p.first) << a[i++] << *pc << letter() << i << ('A' + 1);
      }
    `)).toBe('ABAZ166')
  })

  it('uses the same hexadecimal addresses for cout and %p', () => {
    expect(run(`
      int main() {
        int x = 5;
        int *p = &x;
        cout << p << ' ';
        printf("%p %p", &x, nullptr);
      }
    `)).toBe('0x4 0x4 0x0')
  })

  it('formats printf arguments with 32-bit integer conversions and returns the output length', () => {
    expect(run(String.raw`
      #include <cstdio>
      int main() {
        int n = printf("%d %i %u %x %X %% ", -2, 3, -1, 255, 48879);
        std::printf("%f %.2f %c %s\n%d", 2.5, 3.1251, 65, "done", n);
      }
    `)).toBe('-2 3 4294967295 ff BEEF % 2.500000 3.13 A done\n26')
  })

  it('reads literal pointers, mutable copies and format strings from byte memory', () => {
    expect(run(String.raw`
      const char *fmt = "%s %c %d\n";
      int main() {
        const char *word = "ab" "cd";
        char copy[] = "abcd";
        copy[0] = 'A';
        cout << word << ' ' << copy << ' ' << (word + 1) << ' ';
        printf(fmt, word + 2, word[1], word[4]);
      }
    `)).toBe('abcd Abcd bcd cd b 0\n')
  })

  it('prints slices of char arrays and pointers without losing their character type', () => {
    expect(run(`
      int main() {
        char word[6] = "hello";
        char *p = word;
        cout << (word + 1) << ' ' << (p += 2) << ' ' << "abc"[1];
        printf(" %s", 3 + word);
      }
    `)).toBe('ello llo b lo')
  })

  it('counts UTF-8 bytes and evaluates printf arguments only once', () => {
    expect(run(`
      int main() {
        int i = 1;
        int n = printf("%s%d", "café", i++);
        cout << ' ' << n << ' ' << i;
      }
    `)).toBe('café1 6 2')
  })

  it('joins UTF-8 across printf and cout and counts bytes per printf call', () => {
    expect(run(String.raw`
      int main() {
        const char *word = "café";
        int bytes = 0;
        for (int i = 0; i < 5; ++i)
          bytes += printf("%c", word[i]);
        cout << ' ' << bytes << ' ' << '\xe2';
        int tail = printf("%s%c", "\x82", 0xac);
        cout << ' ' << tail;
      }
    `)).toBe('café 5 € 2')
  })

  it('counts malformed UTF-8 bytes and flushes incomplete sequences on newline and exit', () => {
    expect(run(String.raw`
      int main() {
        int n = printf("%s%c", "\x80", 0xe2);
        cout << endl << n << "\xf0\x9f";
      }
    `)).toBe('\uFFFD\uFFFD\n2\uFFFD')
  })

  it('keeps one read-only allocation per literal across loop iterations', () => {
    expect(run(`
      int main() {
        const char *first;
        for (int i = 0; i < 3; ++i) {
          const char *p = "shared";
          if (i == 0) first = p;
          cout << (first == p);
        }
      }
    `)).toBe('111')
    expect(() => run(`int main() { char *p = "abc"; p[1] = 'x'; }`)).toThrow(/read-only/i)
    expect(() => run(`int main() { char *p = "abc"; delete p; }`)).toThrow(/read-only/i)
  })

  it('rejects unterminated or expired strings instead of reading neighboring bytes', () => {
    expect(() => run(`int main() { char a[1]; a[0] = 'x'; char b = 0; printf("%s", a); }`))
      .toThrow(/terminat/i)
    expect(() => run(`int main() { char *p; { char a[2]; p = a; } cout << p; }`))
      .toThrow(/use after free/i)
  })

  it('bounds pointer scans to the character array containing the starting byte', () => {
    expect(() => run(`struct S { char a[2]; char b; };
      int main() { S s; s.a[1] = 'x'; const char *p = &s.a[1]; printf("%s", p); }`))
      .toThrow(/unterminated/i)
    expect(() => run(`int main() {
      char rows[2][2]; rows[0][0] = 'x'; rows[0][1] = 'y';
      const char *p = rows[0]; cout << p;
    }`)).toThrow(/unterminated/i)
  })

  it('calls a user-defined scanf and evaluates its address argument once, ignoring comments', () => {
    expect(run(`
      int scanf(/* destination */ int *ptr) { return ++*ptr; }
      int main() {
        int a[1];
        a[0] = 3;
        int i = 0;
        cout << scanf(/* first slot */ &a[i++]) << ' ' << i << ' ' << a[0];
      }
    `)).toBe('4 1 4')
  })

  it('names an unsupported qualified operand', () => {
    expect(() => run('int main() { int n = 0; std::cin >> n; }')).toThrow('Unsupported: std::cin')
  })

  it('calls a user-defined breakpoint with its declared parameters', () => {
    expect(run(`int breakpoint(int n) { return n + 2; }
      int main() { cout << breakpoint(1); }`)).toBe('3')
  })

  it('reports missing printf arguments and unsupported conversions', () => {
    expect(() => run('int main() { printf("%d"); }')).toThrow(/missing.*%d/i)
    expect(() => run('int main() { printf("%q", 2); }')).toThrow(/unsupported.*%q/i)
    expect(() => run('int main() { int n = 42; printf("%s", &n); }')).toThrow(/char/i)
  })
})

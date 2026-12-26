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

  it('decodes escapes and adjacent strings, stopping strings but not characters at NUL', () => {
    expect(run(String.raw`
      int main() {
        cout << "a\"b\\" /* join */ "\n\t\r" << "c\0d" << '\0' << '\'' << '\\';
        printf(" %s" "!", "hello" " world\0ignored");
      }
    `)).toBe('a"b\\\n\t\rc\0\'\\ hello world!')
  })

  it('distinguishes integer and floating-point precision for large and small numbers', () => {
    expect(run(`
      int main() {
        double d = 1000000.0;
        ::std::cout << 1000000 << ' ' << d << ' ' << (d + 1) << ' ' << 1e-5 << ::std::endl;
      }
    `)).toBe('1000000 1e+06 1e+06 1e-05\n')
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

  it('reports missing printf arguments and unsupported conversions', () => {
    expect(() => run('int main() { printf("%d"); }')).toThrow(/missing.*%d/i)
    expect(() => run('int main() { printf("%q", 2); }')).toThrow(/unsupported.*%q/i)
    expect(() => run('int main() { int n = 42; printf("%s", &n); }')).toThrow(/char/i)
  })
})

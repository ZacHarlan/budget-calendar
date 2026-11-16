/**
 * Arithmetic for the chat model, which is told never to do sums in its head:
 * + − × ÷, powers, percentages of a whole ("12%" = 0.12), parentheses, and
 * numbers written the way money is ("$1,234.56"). A small parser — never
 * `eval` — so nothing but arithmetic can run.
 */
export function calculate(expression: string): number {
  const source = expression.replace(/[$,\s]/g, '').replace(/[×x]/g, '*').replace(/÷/g, '/').replace(/[−–]/g, '-');
  if (source.length === 0 || source.length > 500) throw new Error('Give an arithmetic expression (at most 500 characters).');
  let at = 0;

  const peek = () => source[at];
  const expect = (char: string) => {
    if (source[at] !== char) throw new Error(`Expected "${char}" at position ${at + 1}.`);
    at += 1;
  };

  function number(): number {
    const match = /^\d*\.?\d+(?:e[+-]?\d+)?/i.exec(source.slice(at));
    if (!match) throw new Error(`Expected a number at position ${at + 1}.`);
    at += match[0].length;
    let value = Number(match[0]);
    if (peek() === '%') {
      at += 1;
      value /= 100;
    }
    return value;
  }

  function primary(): number {
    if (peek() === '(') {
      at += 1;
      const value = sum();
      expect(')');
      return value;
    }
    return number();
  }

  /** Powers bind tighter than a sign: -2^2 is -4, and 2^-1 is 0.5. */
  function power(): number {
    const base = primary();
    if (peek() === '^') {
      at += 1;
      return base ** signed();
    }
    return base;
  }

  function signed(): number {
    if (peek() === '-') {
      at += 1;
      return -signed();
    }
    if (peek() === '+') {
      at += 1;
      return signed();
    }
    return power();
  }

  function product(): number {
    let value = signed();
    while (peek() === '*' || peek() === '/') {
      const op = source[at++];
      const right = signed();
      if (op === '/' && right === 0) throw new Error('Division by zero.');
      value = op === '*' ? value * right : value / right;
    }
    return value;
  }

  function sum(): number {
    let value = product();
    while (peek() === '+' || peek() === '-') {
      const op = source[at++];
      const right = product();
      value = op === '+' ? value + right : value - right;
    }
    return value;
  }

  const result = sum();
  if (at !== source.length) throw new Error(`Unexpected "${source[at]}" at position ${at + 1}.`);
  if (!Number.isFinite(result)) throw new Error('The result is not a finite number.');
  // Floating point noise (0.1 + 0.2) is not a real digit.
  return Number(result.toPrecision(12));
}

export function calculate(expression) {
  if (typeof expression !== "string") {
    throw new Error("Enter an arithmetic expression.");
  }
  expression = expression.trim();
  if (expression.length === 0 || expression.length > 200) {
    throw new Error("Enter an expression of 1–200 characters.");
  }

  const tokens = [];
  const tokenPattern = /\s*(?:(\d+(?:\.\d*)?|\.\d+)|(\*\*|[()+\-*/%]))/gy;
  let position = 0;
  while (position < expression.length) {
    tokenPattern.lastIndex = position;
    const match = tokenPattern.exec(expression);
    if (!match) {
      throw new Error("Use only numbers, parentheses, and +, -, *, /, %, ** operators.");
    }
    tokens.push(match[1] ? Number(match[1]) : match[2]);
    position = tokenPattern.lastIndex;
  }

  let cursor = 0;
  function primary() {
    const token = tokens[cursor++];
    if (token === "(") {
      const value = additive();
      if (tokens[cursor++] !== ")") {
        throw new Error("Check the parentheses in the expression.");
      }
      return value;
    }
    if (typeof token === "number") {
      return token;
    }
    throw new Error("The expression is incomplete.");
  }

  function power() {
    const left = primary();
    if (tokens[cursor] === "**") {
      cursor++;
      const exponent = unary();
      if (Math.abs(exponent) > 1000) {
        throw new Error("Exponent is too large.");
      }
      return left ** exponent;
    }
    return left;
  }

  function unary() {
    if (tokens[cursor] === "+" || tokens[cursor] === "-") {
      const operator = tokens[cursor++];
      const value = unary();
      return operator === "-" ? -value : value;
    }
    return power();
  }

  function multiplicative() {
    let value = unary();
    while (["*", "/", "%"].includes(tokens[cursor])) {
      const operator = tokens[cursor++];
      const right = unary();
      if ((operator === "/" || operator === "%") && right === 0) {
        throw new Error("Division by zero is not allowed.");
      }
      value =
        operator === "*"
          ? value * right
          : operator === "/"
            ? value / right
            : value % right;
    }
    return value;
  }

  function additive() {
    let value = multiplicative();
    while (tokens[cursor] === "+" || tokens[cursor] === "-") {
      const operator = tokens[cursor++];
      const right = multiplicative();
      value = operator === "+" ? value + right : value - right;
    }
    return value;
  }

  const result = additive();
  if (cursor !== tokens.length || !Number.isFinite(result)) {
    throw new Error("Enter a valid expression with a finite result.");
  }
  return result;
}

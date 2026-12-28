"""Checks the sums in an answer: "5^5 = 3125 ≡ 31 (mod 33)" can be worked out without any AI.

Only what is numbers through and through is checked. Whatever holds a symbol, a unit or a word is
left alone, so this finds slips in arithmetic and never judges anything else.
"""

import ast
import math
import operator
import re
from collections.abc import Callable
from dataclasses import dataclass

# How far apart two sides may be when either is rounded: a worked example rounds at every step.
ROUNDED = 0.03
LARGEST_POWER = 2_000
_MATH = re.compile(r"\$\$(.+?)\$\$|\\\[(.+?)\\\]|\\\((.+?)\\\)|\$(.+?)\$", re.S)
_CHAIN = re.compile(r"(\\approx|\\equiv|\\simeq|\\neq?|\\leq?|\\geq?|\\ll|\\gg|≈|≡|≠|≤|≥|<|>|=)")
_MODULUS = re.compile(r"\(?\s*\\?(?:pmod|bmod|mod)\s*\{?\s*(\d+)\s*\}?\s*\)?")
_FRACTION = re.compile(r"\\[dt]?frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}")
_ROOT = re.compile(r"\\sqrt\s*\{([^{}]*)\}")
_WORDS = {"\\times": "*", "\\cdot": "*", "×": "*", "·": "*", "\\div": "/", "÷": "/", "−": "-"}
_PLAIN = re.compile(r"[\d\s.+\-*/(),]*(?:(?:gcd|sqrt|exp|ln)\([\d\s.+\-*/(),]*)*")
_OPERATORS: dict[type[ast.AST], Callable[..., float]] = {
    ast.Add: operator.add,
    ast.Sub: operator.sub,
    ast.Mult: operator.mul,
    ast.Div: operator.truediv,
    ast.UAdd: operator.pos,
    ast.USub: operator.neg,
}
_CALLS: dict[str, Callable[..., float]] = {
    "gcd": math.gcd,
    "sqrt": math.sqrt,
    "exp": math.exp,
    "ln": math.log,
}


@dataclass(frozen=True)
class Slip:
    """Two sides that were said to be the same and are not."""

    written: str
    left: str
    right: str
    modulus: int | None = None


@dataclass(frozen=True)
class _Side:
    value: float
    exact: bool
    # Half of its last digit, for a number that was written out: 0.04 may stand for 0.0424.
    room: float = 0.0


def slips(text: str) -> list[Slip]:
    # "5^5 = 23" is right in an answer that said once that it works modulo 33.
    moduli = {int(m) for m in re.findall(r"mod(?:ulo)?[\s{}]*(\d+)", text)} - {0}
    found: list[Slip] = []
    for match in _MATH.finditer(text):
        written = next(group for group in match.groups() if group is not None)
        # Rows and separate statements are chains of their own.
        for statement in re.split(r"\\\\|\\q?quad|\\Rightarrow|\\implies|\\to\b|;|,\s", written):
            found.extend(_in_chain(statement.replace("&", ""), moduli))
    return list(dict.fromkeys(found))


def _in_chain(statement: str, named: set[int]) -> list[Slip]:
    moduli = {int(m) for m in _MODULUS.findall(statement)}
    parts = _CHAIN.split(_MODULUS.sub("", statement))
    if len(moduli) > 1:
        return []
    modulus = moduli.pop() if moduli else None
    if modulus == 0:
        return []
    found = []
    for at in range(1, len(parts), 2):
        sign, left, right = parts[at], _side(parts[at - 1]), _side(parts[at + 1])
        if left is None or right is None:
            continue
        if sign not in ("=", "≈", "\\approx", "\\simeq", "≡", "\\equiv"):
            continue
        if modulus is not None:
            # "3125 = 23 (mod 33)", where the sides may also be the same without it.
            if not (left.exact and right.exact) or (left.value - right.value) % modulus == 0:
                continue
        elif (
            sign in ("≡", "\\equiv")
            or _same(left, right, sign == "=")
            or (left.exact and right.exact)
            and any((left.value - right.value) % modulo == 0 for modulo in named)
        ):
            continue
        written = " ".join(statement.split())
        found.append(Slip(written, _shown(left), _shown(right), modulus))
    return found


def _same(left: _Side, right: _Side, equal: bool) -> bool:
    if equal and left.exact and right.exact:
        return math.isclose(left.value, right.value, rel_tol=1e-9)
    largest = max(abs(left.value), abs(right.value))
    return abs(left.value - right.value) <= max(ROUNDED * largest, left.room, right.room) + 1e-12


def _shown(side: _Side) -> str:
    return f"{side.value:.6g}" if side.value % 1 or abs(side.value) >= 1e15 else f"{side.value:.0f}"


def _side(written: str) -> _Side | None:
    text = re.sub(r"\\(?:left|right|displaystyle|,|;|!|:| )", " ", written).strip().rstrip(".,")
    for word, sign in _WORDS.items():
        text = text.replace(word, sign)
    text = text.replace("\\gcd", "gcd").replace("\\ln", "ln").replace("\\exp", "exp")
    text = re.sub(r"(?<=\d)(?:\{,\}|,)(?=\d{3}(?!\d))", "", text)
    before = None
    while before != text:  # from the inside out
        before = text
        text = _FRACTION.sub(r"((\1)/(\2))", text)
        text = _ROOT.sub(r"sqrt(\1)", text)
        text = re.sub(r"\^\s*\{([^{}]*)\}", r"**(\1)", text)
    text = re.sub(r"\^\s*(\d)", r"**\1", text)
    text = re.sub(r"(?<=[\d)])\s*(?=\()", "*", text)
    if not text or not _PLAIN.fullmatch(text):
        return None
    try:
        value = _worked_out(ast.parse(text.strip(), mode="eval").body)
    except (SyntaxError, ValueError, TypeError, ArithmeticError, RecursionError, MemoryError):
        return None
    if not math.isfinite(value):
        return None
    literal = re.fullmatch(r"-?\d+(?:\.(\d+))?(\*10\*\*\(?(-?\d+)\)?)?", text.replace(" ", ""))
    room = 0.0
    if literal and (literal[1] or literal[2]):
        room = 0.51 * 10.0 ** (int(literal[3] or 0) - len(literal[1] or ""))
    return _Side(value, "." not in text and value == int(value), room)


def _worked_out(node: ast.AST) -> float:
    if isinstance(node, ast.Constant) and isinstance(node.value, int | float):
        return node.value
    if isinstance(node, ast.UnaryOp) and type(node.op) in _OPERATORS:
        return _OPERATORS[type(node.op)](_worked_out(node.operand))
    if isinstance(node, ast.BinOp):
        left, right = _worked_out(node.left), _worked_out(node.right)
        if isinstance(node.op, ast.Pow):
            if abs(right) > LARGEST_POWER or abs(left) > 1e12:
                raise ValueError("too large to work out")
            return float(left**right) if isinstance(right, float) or right < 0 else left**right
        if type(node.op) in _OPERATORS:
            return _OPERATORS[type(node.op)](left, right)
    if isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id in _CALLS:
        return _CALLS[node.func.id](*(_worked_out(arg) for arg in node.args))
    raise ValueError("not a sum")

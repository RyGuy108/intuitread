import pytest

from app.ai.sums import slips


@pytest.mark.parametrize(
    "text",
    [
        r"$5^5 = 3125 \equiv 23 \pmod{33}$",
        r"$2 + 2 = 4$ and $$\frac{0.3}{30}+\frac{0.2}{60} = \frac{1}{75}$$",
        r"$(ff)=\frac{0.5}{0.5+1/75}=\frac{75}{77}\approx 0.9740$",
        r"$38.5\times(75/77)^{30}\approx 17.48$",
        r"$0.9^{30}\approx 0.04$",  # rounded to one digit
        r"Working modulo 33, $5^5 = 23$.",
        r"$10{,}000 \times 0.03 = 300$",
        r"$\gcd(24, 33) = 3$ and $\sqrt{16} = 4$",
        # Nothing here is numbers through and through.
        r"$x = 5$, $a_1 = 3$, $70\,M_\odot = 207\ \text{km}$, $5 \neq 6$, $3 < 2$",
        "It cost $5 and then $10 = more.",
        r"$9^{9^{9^9}} = 1$ and $1/0 = 2$",
    ],
)
def test_sound_sums_and_what_is_not_a_sum_pass(text: str) -> None:
    assert slips(text) == []


@pytest.mark.parametrize(
    ("text", "left", "right"),
    [
        # From real answers of Claude.
        (r"$x^{r/2}=5^5=3125\equiv 26 \pmod{33}$", "3125", "26"),
        (r"$\gcd(5^5+1,33)=\gcd(32,33)=1$", "3", "1"),
        (r"$$0.5 \times 0.5 = 0.35$$", "0.25", "0.35"),
        (r"\(12 \cdot 12 = 142\)", "144", "142"),
    ],
)
def test_a_wrong_sum_is_found(text: str, left: str, right: str) -> None:
    (slip,) = slips(text)
    assert (slip.left, slip.right) == (left, right)

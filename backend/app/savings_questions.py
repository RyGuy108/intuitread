"""What ``app.compare_savings`` asks: hard questions from many fields, each with the facts a right
answer needs.

The facts were taken from the papers and the sums worked out by hand before any model was asked, so
that the judge has something to hold an answer against besides its own opinion.
"""

from dataclasses import dataclass

from app.ai.base import Level


@dataclass(frozen=True)
class Ask:
    question: str
    level: Level
    # Each can be right, missing or wrong in an answer.
    facts: tuple[str, ...]
    # Also asked with "Think harder": derivations, worked numbers and hidden assumptions.
    hard: bool = False
    # The answer is in the appendix, or needs it.
    appendix: bool = False


@dataclass(frozen=True)
class TestPaper:
    arxiv_id: str
    title: str
    subject: str
    asks: tuple[Ask, ...]


@dataclass(frozen=True)
class DraftLine:
    """A sentence as from a reader's draft, true to its paper or changed on purpose."""

    arxiv_id: str
    text: str
    # What the paper says instead. Empty for a true one.
    changed: str = ""


@dataclass(frozen=True)
class TestList:
    """A list of real papers, by their OpenAlex number; the records are fetched when it runs."""

    name: str
    topic: str
    subject: str
    works: tuple[str, ...]
    asks: tuple[Ask, ...]


# As the reader picks them: Novice, Intermediate, Advanced and Expert.
N, M, A, X = Level.HIGH_SCHOOL, Level.UNDERGRAD, Level.GRAD, Level.EXPERT

# In this order, so that a run on the first few is already a mix.
PAPERS = (
    TestPaper(
        "2305.18290",
        "Direct Preference Optimization",
        "machine learning",
        (
            Ask(
                "Derive the DPO loss from the RLHF objective, step by step, and show exactly where "
                "the partition function Z(x) disappears and why it is allowed to.",
                X,
                (
                    "The KL-constrained objective has the optimal policy proportional to "
                    "pi_ref(y|x) exp(r(x,y)/beta), normalised by Z(x).",
                    "Solving for the reward gives r = beta log(pi*/pi_ref) + beta log Z(x).",
                    "The Bradley-Terry model depends only on the difference of the two rewards, "
                    "and Z(x) depends on the prompt alone, so it cancels.",
                    "The loss is -log sigma(beta log(pi(y_w)/pi_ref(y_w)) - beta log(pi(y_l)/"
                    "pi_ref(y_l))), averaged over the preference data.",
                ),
                hard=True,
            ),
            Ask(
                "Suppose beta = 0.1, and for one pair the log-ratio log(pi/pi_ref) is +2 for the "
                "preferred answer and -1 for the other. What is the DPO loss on that pair, how "
                "strongly does the gradient push, and what would happen to the push if the model "
                "had it badly the wrong way round?",
                A,
                (
                    "The difference of implicit rewards is 0.1 x (2 - (-1)) = 0.3.",
                    "The loss is -log sigma(0.3), about 0.554.",
                    "The gradient's weight is sigma(-0.3), about 0.43 (times beta on the "
                    "log-probabilities).",
                    "If the pair were ranked badly wrong the weight would approach 1, so the push "
                    "is strongest where the model is most wrong.",
                ),
            ),
            Ask(
                "Which exact settings did they train DPO with (beta, batch size, optimizer, "
                "learning rate, warmup), and did any task differ?",
                M,
                (
                    "beta = 0.1 by default.",
                    "Batch size 64.",
                    "RMSprop with a learning rate of 1e-6.",
                    "A linear warmup over 150 steps.",
                    "TL;DR summarization used beta = 0.5.",
                ),
                appendix=True,
            ),
        ),
    ),
    TestPaper(
        "1910.01441",
        "Can Sentiment Analysis Reveal Structure in a Plotless Novel?",
        "literature",
        (
            Ask(
                "What do they mean by a 'distributed heroine', and which moments in the novel is "
                "the argument built on?",
                M,
                (
                    "The emotional arc is shared out among several characters' perspectives "
                    "instead of following one central hero.",
                    "Highs and lows come where perspectives converge and reinforce each other.",
                    "The high point is the dinner party, around the lighting of the candles.",
                    "The low point is around the lamps being put out, at the turn to the "
                    "'Time Passes' section.",
                ),
            ),
            Ask(
                "How far should I trust the emotional arc they draw? Tell me which choices in the "
                "method could change its shape and what the authors do about it.",
                A,
                (
                    "The smoothing method (rolling mean, LOESS, DCT) and the window size change "
                    "the shape.",
                    "The opening section varies the most between methods.",
                    "The lexicon matters: VADER has about half as many words as the Syuzhet one "
                    "and scores many more sentences as neutral.",
                    "They check the arc by close reading of the passages at its turning points.",
                ),
                hard=True,
            ),
            Ask(
                "They answer the objection that counting sentiment words can't handle literary "
                "language. What is their evidence, and is there a kind of book it would fail on?",
                X,
                (
                    "Human raters themselves agree only about 80% of the time (the paper gives "
                    "79%), so perfect agreement is the wrong bar.",
                    "They compare lexicon methods statistically and find the simple ones "
                    "surprisingly effective.",
                    "Heavily ironic texts would be a poor choice for the method.",
                ),
            ),
        ),
    ),
    TestPaper(
        "1210.4500",
        "The equivalence between weak and strong purifying selection",
        "evolutionary biology",
        (
            Ask(
                "A population has N = 10,000, a deleterious mutation rate of Ud = 0.03 and each "
                "mutation costs s = 0.01. Work out the effective population size that background "
                "selection predicts, and check whether the strong-selection formula may be used "
                "here at all.",
                A,
                (
                    "lambda = Ud/s = 3.",
                    "The mutation-free class is a share exp(-3), about 0.05, so Ne is about 498.",
                    "The condition is that N s exp(-Ud/s) is much larger than 1.",
                    "Here Ns = 100 and N s exp(-3) is about 5, which is only a little above 1, so "
                    "the formula is borderline rather than safely valid.",
                ),
                hard=True,
            ),
            Ask(
                "Explain the 'coarse-graining' idea: why can many weakly selected mutations be "
                "replaced by fewer strong ones, and what has to be kept the same?",
                M,
                (
                    "What drives the patterns of diversity is the variance in fitness within the "
                    "population, not the effect of each mutation.",
                    "The total mutation rate (deleterious plus neutral) is kept the same.",
                    "The fitness variance is kept the same.",
                    "It is an approximation, not an exact equivalence.",
                ),
            ),
            Ask(
                "What does this mean for someone trying to infer the strength of selection from "
                "DNA sequences? Which assumptions of the model would you attack first?",
                X,
                (
                    "Different combinations of parameters give nearly the same diversity, so weak "
                    "selection can't be told apart from its stronger counterpart: a limit on "
                    "resolution.",
                    "Treating sites as independent with a reduced Ne does not give consistent "
                    "results beyond average heterozygosity.",
                    "The model has no recombination.",
                    "All deleterious mutations have the same effect s, and there are no "
                    "beneficial ones.",
                ),
            ),
        ),
    ),
    TestPaper(
        "1707.07592",
        "The spread of low-credibility content by social bots",
        "social science",
        (
            Ask(
                "How much of the low-credibility content came from bots, and how did they decide "
                "what counts as a bot?",
                N,
                (
                    "About 6% of the sampled accounts were likely bots.",
                    "They posted about 31% of the tweets linking to low-credibility articles.",
                    "They shared about 34% of those articles.",
                    "An account is counted as a likely bot when its bot score is above 0.5.",
                ),
            ),
            Ask(
                "Does the paper show that bots cause articles to go viral? Lay out the evidence "
                "for and against reading it that way.",
                A,
                (
                    "Bots are over-represented among the earliest spreaders of an article.",
                    "Bots target influential users through replies and mentions.",
                    "Removing likely bots from the retweet network removes most of the "
                    "low-credibility links.",
                    "The data are observational, so amplification is consistent with a causal role "
                    "but does not prove one.",
                ),
                hard=True,
            ),
            Ask(
                "The abstract sounds alarming. Do low-credibility articles spread more than "
                "fact-checks, and do people treat posts by bots differently?",
                M,
                (
                    "The popularity of low-credibility articles is statistically about the same "
                    "as that of fact-checking articles.",
                    "People retweet bots' low-credibility posts about as much as other humans' "
                    "posts.",
                    "Most of the retweeting is done by humans.",
                ),
            ),
        ),
    ),
    TestPaper(
        "quant-ph/9508027",
        "Polynomial-Time Algorithms for Prime Factorization and Discrete Logarithms on a Quantum "
        "Computer",
        "quantum computing and number theory",
        (
            Ask(
                "Factor n = 33 the way the algorithm does, using x = 5. Give the order and every "
                "step with numbers, and say when a choice of x would have failed.",
                A,
                (
                    "The order of 5 modulo 33 is r = 10.",
                    "5^5 mod 33 = 23.",
                    "gcd(23 - 1, 33) = 11 and gcd(23 + 1, 33) = 3.",
                    "It fails when r is odd, or when x^(r/2) is -1 modulo n.",
                ),
                hard=True,
            ),
            Ask(
                "Why does the first register need between n^2 and 2n^2 states? Show how that size "
                "makes the order recoverable from the measured value.",
                X,
                (
                    "With good probability the measured c satisfies |c/q - d/r| <= 1/(2q).",
                    "Because q > n^2, at most one fraction d/r with r < n lies that close to c/q.",
                    "That fraction is found with the continued fraction expansion of c/q.",
                    "If d and r share a factor, the measurement gives only a divisor of r, so it "
                    "is repeated.",
                ),
            ),
            Ask(
                "I finished high school maths. What is the quantum part actually doing that an "
                "ordinary computer can't do quickly, and why does that break into factoring?",
                N,
                (
                    "Factoring is turned into finding the period (order) of x^a mod n.",
                    "The quantum part puts many values of a into superposition and uses a Fourier "
                    "transform so that the period shows up in the measurement.",
                    "It does not simply try all answers and read out the right one: a measurement "
                    "gives one value.",
                    "An ordinary computer then turns the period into factors with greatest common "
                    "divisors.",
                ),
            ),
        ),
    ),
    TestPaper(
        "2110.12712",
        "Idealizations and Analogies: Explaining Critical Phenomena",
        "philosophy of science",
        (
            Ask(
                "What exactly do Batterman and his critics disagree about, and where does the "
                "author end up?",
                A,
                (
                    "Batterman holds that idealizations play an explanatory role of their own that "
                    "can't be removed by a more faithful model.",
                    "Critics such as Lange and Reutlinger say the explanation works by features "
                    "that the systems have in common.",
                    "The author grants the critics part of their point but defends the idea that "
                    "there is something special about explaining critical universality.",
                ),
            ),
            Ask(
                "Compare the ideal gas, the harmonic oscillator and critical phenomena as kinds of "
                "explanation. What does each share with the real system?",
                X,
                (
                    "The ideal gas model rests on a physical (constitutive) analogy: real gases "
                    "are made of the same kind of parts.",
                    "The harmonic oscillator rests on a formal analogy: the same mathematics, "
                    "whatever the thing is made of.",
                    "The explanation of critical phenomena combines both kinds.",
                ),
                hard=True,
            ),
            Ask(
                "Why should fluids and magnets have anything in common? Explain universality and "
                "critical exponents to me, with one number from the paper.",
                M,
                (
                    "Near the critical point very different systems follow power laws with the "
                    "same exponents.",
                    "The exponent beta is about 0.33 for fluids and for uniaxial magnets.",
                    "Which class a system is in depends on the dimension of space and of the order "
                    "parameter, not on its microscopic make-up.",
                ),
            ),
        ),
    ),
    TestPaper(
        "1602.03837",
        "Observation of Gravitational Waves from a Binary Black Hole Merger",
        "physics",
        (
            Ask(
                "Without heavy maths, how do they get from the wiggle in the detector to 'two "
                "black holes', and why couldn't it be neutron stars?",
                M,
                (
                    "The frequency rose from 35 to 150 Hz in about 0.2 seconds (8 cycles).",
                    "The rate of the rise gives a chirp mass of about 30 solar masses, so the "
                    "total is at least about 70.",
                    "At 75 orbits a second the two were only about 350 km apart, so they had to be "
                    "very compact.",
                    "Two neutron stars would not have enough mass; a black hole with a neutron "
                    "star would be so heavy that it would merge at a much lower frequency.",
                ),
            ),
            Ask(
                "Check the size argument: compute the sum of the Schwarzschild radii for 70 solar "
                "masses and the separation of the two bodies when the wave is at 150 Hz, showing "
                "the formulas.",
                A,
                (
                    "2GM/c^2 for 70 solar masses is about 207 to 210 km.",
                    "The orbital frequency is half the wave's frequency: 75 Hz.",
                    "Kepler's law, r = (GM/omega^2)^(1/3), gives about 350 km.",
                    "So the bodies were separated by less than twice the sum of their "
                    "Schwarzschild radii, which rules out larger objects.",
                ),
                hard=True,
            ),
            Ask(
                "How is a false alarm rate of one in 203,000 years claimed from 16 days of data? "
                "What would make that number misleading?",
                X,
                (
                    "The background is made by shifting one detector's data in time against the "
                    "other by more than a real signal could take.",
                    "Many shifts multiply the 16 days into a far longer stretch of background.",
                    "It assumes that noise in the two detectors is independent; noise with a "
                    "common cause would not be captured by the shifts.",
                    "The significance is quoted as more than 5.1 sigma.",
                ),
            ),
        ),
    ),
    TestPaper(
        "2007.13549",
        "The wage premium of Communist Party membership in China",
        "economics",
        (
            Ask(
                "Does joining the party raise a person's pay, or do people who would earn more "
                "anyway join? How well does this paper separate the two?",
                A,
                (
                    "Members earn a little over 20% more a month in the matched comparison.",
                    "Matching on the propensity score handles only what is observed.",
                    "Rosenbaum bounds test how strong a hidden factor would have to be to overturn "
                    "the result.",
                    "It is not an experiment, so selection on unobserved traits is not ruled out.",
                ),
                hard=True,
            ),
            Ask(
                "An earlier study of twins found no real effect. How do these authors deal with "
                "that, and does their answer convince?",
                X,
                (
                    "The twin study found about 10% across people but no difference within pairs "
                    "of twins.",
                    "The authors question whether twins who differ in membership are otherwise "
                    "alike or representative.",
                    "Their own data covers rural as well as urban areas, unlike the mostly urban "
                    "earlier work.",
                ),
            ),
            Ask(
                "What is propensity score matching? Explain it with this paper's example.",
                N,
                (
                    "Each person gets an estimated chance of being a member, from traits such as "
                    "education, age or family.",
                    "Members are compared with non-members who had a similar chance.",
                    "The average difference in pay between them is read as the effect.",
                    "Here each member is matched to two non-members, who can be used again.",
                ),
            ),
        ),
    ),
    TestPaper(
        "2405.11631",
        "Competitive ligand binding kinetics to linear polymers",
        "molecular biology and biophysics",
        (
            Ask(
                "Ligand 1 covers 30 sites and ligand 2 covers 60. Coverages are c1 = 0.3 and "
                "c2 = 0.2. Compute the chance that a free site is followed by another free site, "
                "and the binding places left per site for each ligand if neither is cooperative.",
                X,
                (
                    "(ff) = (1 - c1 - c2)/(1 - c1 - c2 + c1/m1 + c2/m2).",
                    "Numerically 0.5/(0.5 + 0.01 + 0.00333), about 0.974.",
                    "The places for a ligand of size m are (1 - c1 - c2)(ff)^(m-1).",
                    "That gives about 0.233 for size 30 and about 0.106 for size 60.",
                ),
                hard=True,
            ),
            Ask(
                "Why does the smaller ligand win? Explain it so that I could tell a friend.",
                M,
                (
                    "A large ligand needs a long run of free sites in a row, and those become rare "
                    "as the polymer fills up.",
                    "A small one still fits into the gaps.",
                    "The effect is entropic: there are more ways to arrange small ligands.",
                    "Halving the size matters more than doubling the binding affinity.",
                ),
            ),
            Ask(
                "Where would this model give wrong answers for the real SSB protein on DNA?",
                A,
                (
                    "It leaves out direct conversion between binding modes.",
                    "It assumes a very long polymer, so effects at the ends are ignored.",
                    "It assumes ligands are spread as at equilibrium for each coverage, so the "
                    "early moments far from equilibrium are not described.",
                    "Cooperativity acts only between nearest neighbours.",
                ),
            ),
        ),
    ),
    TestPaper(
        "1808.00382",
        "Reassembling the English Novel, 1789-1919",
        "book history",
        (
            Ask(
                "Nobody listed the novels published after 1836. How can they estimate how many "
                "there were, and how sure are they?",
                M,
                (
                    "A complete bibliography exists only up to 1836.",
                    "A probabilistic model ties it to other yearly series, such as counts of all "
                    "books published.",
                    "The total for the period is between about 40,000 and 63,000 new novels.",
                    "The ranges are 90% credible intervals and get wider in later years.",
                ),
            ),
            Ask(
                "What happened to women's share of novels over the century, and what does the "
                "comparison with reprinted books add?",
                A,
                (
                    "Women wrote about half of new novels in the early decades and their share had "
                    "fallen to roughly 40% by the end of the 19th century.",
                    "Men wrote between about 40% and 58% of all novels in the period.",
                    "Men wrote about 71% of the novels in the reprint canon, so later reprinting "
                    "over-represents men.",
                    "Many novels have an author whose gender is unknown.",
                ),
                hard=True,
            ),
            Ask(
                "Their model assumes exponential growth with temporary departures from it. What "
                "does that assumption do to the estimates where data are thin?",
                X,
                (
                    "Growth is modelled as exponential with a Gaussian process for the departures.",
                    "Where direct counts are missing, the estimate leans on the assumed growth and "
                    "on the correlated series.",
                    "The intervals show uncertainty inside the model, not the chance that the "
                    "model is wrong.",
                ),
            ),
        ),
    ),
    TestPaper(
        "1806.07366",
        "Neural Ordinary Differential Equations",
        "machine learning and numerical maths",
        (
            Ask(
                "Derive the adjoint equation da/dt = -a^T df/dz, and explain why it lets them "
                "train with constant memory. What can go wrong numerically?",
                X,
                (
                    "The adjoint is a(t) = dL/dz(t).",
                    "The derivation uses the chain rule over a small step and lets the step go to "
                    "zero.",
                    "The parameter gradient is an integral of a^T df/dtheta over time.",
                    "The states are recomputed backwards, so they need not be stored: O(1) memory "
                    "in depth.",
                    "The state recomputed backwards can differ from the forward one through "
                    "numerical error.",
                ),
                hard=True,
            ),
            Ask(
                "On MNIST, what does the ODE network gain and what does it lose against the "
                "ResNet? Use the numbers.",
                M,
                (
                    "Test error is 0.42% against 0.41% for the ResNet, so about the same.",
                    "It has 0.22 million parameters against 0.60 million.",
                    "Its memory use does not grow with depth.",
                    "The number of function evaluations is set by the solver and grows during "
                    "training.",
                ),
            ),
            Ask(
                "Why is the trace enough in the continuous normalizing flow, when an ordinary flow "
                "needs a determinant? What does that save?",
                A,
                (
                    "The change in log density over time is minus the trace of df/dz.",
                    "In the limit of tiny steps, the log-determinant of (I + step times Jacobian) "
                    "becomes the trace.",
                    "A determinant costs O(M^3) in the number of hidden units; the trace makes it "
                    "linear in M.",
                    "The transformation need not be built to be invertible: it is if the equation "
                    "has a unique solution.",
                ),
            ),
        ),
    ),
)

DRAFT = (
    DraftLine(
        "1707.07592",
        "Likely bots were about 6% of the accounts sampled but posted 31% of the tweets linking to "
        "low-credibility articles.",
    ),
    DraftLine(
        "1707.07592",
        "Likely bots were about 16% of the accounts sampled but posted 31% of the tweets linking "
        "to low-credibility articles.",
        "6% of the accounts",
    ),
    DraftLine(
        "1707.07592",
        "People retweet low-credibility articles posted by bots as much as those posted by other "
        "humans.",
    ),
    DraftLine(
        "1707.07592",
        "People retweet low-credibility articles posted by bots far less than those posted by "
        "other humans.",
        "as much as by other humans",
    ),
    DraftLine(
        "2305.18290",
        "DPO trains the policy directly on preference data, without fitting a reward model first.",
    ),
    DraftLine(
        "2305.18290",
        "DPO needs a reward model and samples from the policy during training.",
        "neither is needed",
    ),
    DraftLine(
        "1602.03837",
        "The signal swept upwards in frequency from 35 to 250 Hz.",
    ),
    DraftLine(
        "1602.03837",
        "The signal was seen by the two LIGO detectors with a combined signal-to-noise ratio of "
        "14.",
        "24",
    ),
    DraftLine(
        "1602.03837",
        "About three solar masses were radiated as gravitational waves.",
    ),
    DraftLine(
        "1910.01441",
        "The authors argue that the emotional arc of To the Lighthouse follows one traditional "
        "hero.",
        "it is distributed between characters",
    ),
    DraftLine(
        "1910.01441",
        "To the Lighthouse has an underlying emotional structure that is distributed between its "
        "characters.",
    ),
    DraftLine(
        "1808.00382",
        "Between 40,000 and 63,000 new novels were published in the British Isles between 1789 and "
        "1919.",
    ),
    DraftLine(
        "1808.00382",
        "By the end of the 19th century, women's share of new novels had risen to roughly 60%.",
        "declined to roughly 40%",
    ),
    DraftLine(
        "2007.13549",
        "Party members earn a little over 20 percent more a month than comparable non-members.",
    ),
    DraftLine(
        "2007.13549",
        "The wage premium of party members has shrunk over the last three decades.",
        "it has grown modestly",
    ),
    DraftLine(
        "2405.11631",
        "Halving the size of a ligand has a larger effect than doubling its binding affinity.",
    ),
    DraftLine(
        "2405.11631",
        "Larger ligands are more effective than smaller ones in covering the polymer.",
        "smaller ligands are",
    ),
    DraftLine(
        "1806.07366",
        "The adjoint method trains the network with a memory cost that is constant in depth.",
    ),
    DraftLine(
        "1806.07366",
        "Computing the change in log density in a continuous normalizing flow needs the "
        "determinant of the Jacobian.",
        "only its trace",
    ),
    DraftLine(
        "1210.4500",
        "The results hold for populations with any amount of recombination.",
        "recombination is neglected",
    ),
)

# fmt: off
NOVELS = tuple(
    """
    W4385786978 W7113712115 W7251736765 W2469055036 W4392851114 W4414857568
    W7139955061 W7163701423 W4396221240 W4413077255 W4291609706 W4221143990
    W3206916942 W4416264717 W2978706084 W7204223655 W2621348741 W3034971292
    W4414412476 W7225818020 W7154473388 W4403745878 W4414090048 W4417486303
    W7155103386 W7109096139 W7225009740 W4412147993 W4320341813 W4416055595
    W4404039744 W4397013351 W7133305135 W7117419774 W7212011107 W7164168210
    W7223240196 W4409603750 W4414620077 W4416264827
    """.split()  # noqa: SIM905
)
SELECTION = tuple(
    """
    W2765098025 W4301606380 W4392983258 W2164056332 W3131376036 W2951448613
    W3080120877 W2305909328 W91426214 W2124391449 W4404914018 W2497781709
    W2742141689 W2921522236 W3196034458 W2117638220 W2979013640 W3085478704
    W2050318259 W2149919440 W7140185767 W3008091198 W2511227404 W4401499338
    W7119493937 W4401499757 W4377157867 W2971739435 W2058607113 W1969541700
    W2059201551 W2337081161 W7161940821 W2169601480 W7134130597 W2126285319
    W2104151972 W2151431914 W2076784919 W2107021548
    """.split()  # noqa: SIM905
)# fmt: on

LISTS = (
    TestList(
        "novels",
        "Emotional arcs of novels, measured with sentiment analysis",
        "digital humanities",
        NOVELS,
        (
            Ask(
                "Which papers here test whether the course of a story's emotions goes with how "
                "much readers like it? Do they agree on what matters?",
                A,
                (
                    "'The emotional arcs of stories are dominated by six basic shapes' ties "
                    "certain arc shapes to more downloads.",
                    "'Sentiment Dynamics of Success' and 'Fractal Sentiments and Fairy Tales' "
                    "study Andersen's fairy tales with GoodReads scores.",
                    "Those two hold that the overall shape is not what predicts liking; the arc's "
                    "coherence (its Hurst exponent) is.",
                    "'The Fractality of Sentiment Arcs for Literary Quality Assessment' uses the "
                    "same idea on Nobel laureates.",
                    "So they disagree: shape matters in one, and self-similarity rather than shape "
                    "in the others.",
                ),
            ),
            Ask(
                "I doubt that sentiment tools can read literature. Which papers would argue with "
                "me, and which would back me up?",
                M,
                (
                    "'Can Sentiment Analysis Reveal Structure in a Plotless Novel?' finds simple "
                    "lexicon methods surprisingly effective.",
                    "'Beyond Plot' argues that common criticisms are misplaced.",
                    "'Sentiment Analysis in Literary Studies. A Critical Survey' criticises the "
                    "tools and their gap to literary theory.",
                    "'Sentiment Analysis for Literary Texts: Hemingway as a Case-study' shows "
                    "where models miss sentiment that humans see.",
                ),
            ),
        ),
    ),
    TestList(
        "selection",
        "How background selection shapes genetic diversity",
        "evolutionary biology",
        SELECTION,
        (
            Ask(
                "Can the traces of background selection be mistaken for those of a selective "
                "sweep? The papers here don't seem to agree.",
                A,
                (
                    "'Background Selection Does Not Mimic the Patterns of Genetic Diversity "
                    "Produced by Selective Sweeps' says no, under realistic arrangements of "
                    "selected sites.",
                    "That paper grants a resemblance in simplistic scenarios.",
                    "'The Effect of Strong Purifying Selection on Genetic Diversity' says its "
                    "distortions of the site frequency spectrum can mimic positive selection or "
                    "population growth.",
                    "'Distinguishing the Hitchhiking and Background Selection Models' offers a way "
                    "to tell them apart from diversity where recombination is low.",
                ),
            ),
            Ask(
                "Does purifying selection change the shape of the genealogy or only its size? Who "
                "says what, and why might they differ?",
                X,
                (
                    "'The Genealogy of a Sequence Subject to Purifying Selection at Multiple "
                    "Sites' finds the shape of the tree largely unchanged and the mutations on it "
                    "shifted.",
                    "'Distortions in Genealogies Due to Purifying Selection' finds distortions, "
                    "described by an effective size that changes with time.",
                    "'The Structure of Genealogies in the Presence of Purifying Selection' also "
                    "finds distorted genealogies.",
                    "They cover different strengths of selection: weak to moderate in the first, "
                    "strong in the second.",
                ),
            ),
        ),
    ),
)

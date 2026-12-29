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


@dataclass(frozen=True)
class TestPaper:
    arxiv_id: str
    title: str
    subject: str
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
            ),
            Ask(
                "On the out-of-distribution news articles, how do DPO and PPO compare, and how "
                "does that differ from their results on the Reddit summaries? Is the drop the "
                "same for both?",
                A,
                (
                    "On CNN/DailyMail articles DPO wins 36% at temperature 0 and 31% at 0.25.",
                    "PPO wins 26% at temperature 0 and 23% at 0.25.",
                    "On Reddit TL;DR, DPO won about 61% and PPO about 57%, both at temperature 0.",
                    "So both fall a lot, and PPO falls further (about 31 points against 25).",
                    "The win rates are GPT-4's judgements against the reference summaries.",
                ),
            ),
            Ask(
                "Should I believe win rates that GPT-4 hands out? What did their check with "
                "people show, including where the two disagreed?",
                M,
                (
                    "People agreed with GPT-4 about as often as with each other: for DPO 67% to "
                    "70% against 65%.",
                    "People preferred DPO's summaries over PPO's 58% of the time.",
                    "With the simple prompt GPT-4 gave DPO only 47%; with the concise prompt 54%, "
                    "closer to people.",
                    "GPT-4 likes longer, more repetitive summaries than people do under the "
                    "simple prompt.",
                ),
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
            Ask(
                "What did they do to rule out that the arc is just noise, and why did they stay "
                "with the 10% window instead of 5%?",
                M,
                (
                    "They compared the novel with ten versions whose words were shuffled at "
                    "random ('word salads').",
                    "The novel's own plot stands out clearly from the band of shuffled ones.",
                    "A 10% window is about 350 sentences.",
                    "With 5% the turning points were much harder to square with a human reading: "
                    "a high falls on Mr. Bankes's gloomy thoughts at the dinner.",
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
            Ask(
                "What do the authors say causes the distorted patterns of diversity under weak "
                "selection, and how does that differ from what earlier studies blamed?",
                A,
                (
                    "Earlier work blamed Muller's ratchet and weak Hill-Robertson interference.",
                    "The coarse-grained theory leaves both out (apart from the corrections to the "
                    "fitness variance) and still matches the simulations.",
                    "The authors conclude that the variance in ancestral fitness is the main "
                    "driver.",
                    "They allow that the other effects may matter for a full account from first "
                    "principles or in more extreme parameter ranges.",
                ),
            ),
            Ask(
                "Why does purifying selection leave too many rare variants, and why is the site "
                "frequency spectrum handy for real data?",
                N,
                (
                    "Harmful mutations are usually removed before they can drift to noticeable "
                    "frequencies.",
                    "So there are more rare variants than expected without selection.",
                    "It can show a departure from neutrality without knowing the population size "
                    "or the mutation rate beforehand.",
                    "The excess grows with the fitness variance (N sigma).",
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
            Ask(
                "They took accounts out of the retweet network to see what happens. Which "
                "accounts mattered most, and what does that say about bots?",
                A,
                (
                    "Removing the most influential accounts did the most damage to the spread.",
                    "Those most influential accounts are unlikely to be bots.",
                    "Removing accounts with high bot scores was the second-best way to reduce "
                    "low-credibility articles.",
                    "For the total volume of retweets, the bot-score strategy works well only "
                    "once more than 10% of the accounts are removed.",
                    "Removing the most active accounts was less efficient at reducing "
                    "low-credibility articles.",
                ),
            ),
            Ask(
                "Another study (Vosoughi and others) played down the part of bots. How can both "
                "be right, according to this paper?",
                M,
                (
                    "The authors say that the two do not contradict each other.",
                    "The other study looked at a small set of fact-checked articles; this one at "
                    "a much broader set, most of them not fact-checked.",
                    "The other study did not consider that bots reshare links first posted by "
                    "humans.",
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
            Ask(
                "How likely is a random x to give a factor once its order is known? Give the "
                "bound for n = 105, and say for which n the method doesn't work and what is done "
                "then.",
                A,
                (
                    "The chance is at least 1 - 1/2^(k-1), where k is the number of distinct odd "
                    "prime factors of n.",
                    "105 = 3 x 5 x 7, so k = 3 and the bound is 3/4.",
                    "It fails only if the largest powers of 2 dividing the orders modulo each "
                    "prime power all agree.",
                    "It needs n to be odd and not a prime power; factors of prime powers are "
                    "found efficiently with classical methods.",
                ),
            ),
            Ask(
                "What did Shor himself see as the obstacles to building such a machine, and does "
                "the work matter if nobody ever builds one?",
                N,
                (
                    "Decoherence: the superposition is disturbed by the computer's surroundings.",
                    "Operations have to be precise enough to stay accurate over many steps.",
                    "Both get harder as the machine grows, so small ones may be possible while "
                    "large ones are not.",
                    "Even so, the result bears on how hard it is to simulate quantum mechanics on "
                    "a classical computer.",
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
            Ask(
                "The author separates two questions about critical exponents that are easy to mix "
                "up. What are they, and how are they connected?",
                A,
                (
                    "The first is why certain real systems show a given set of critical exponents.",
                    "The second is why the class of systems that share those exponents is defined "
                    "only by the dimension of space d and the number of components n of the order "
                    "parameter.",
                    "Answering the first by pointing to the Ising model relies on the answer to "
                    "the second.",
                    "The renormalization group methods start from one idealized model and answer "
                    "the second along the way, which justifies using that model.",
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
            Ask(
                "How much energy did the merger give off, in joules, and by how much did it "
                "change the length of a 4 km arm at the peak? Show the numbers.",
                A,
                (
                    "About 3 solar masses were radiated, which is roughly 36 + 29 - 62.",
                    "E = mc^2 gives about 5.4 x 10^47 joules.",
                    "The peak strain is about 1.0 x 10^-21.",
                    "The change in length is strain times arm length: about 4 x 10^-18 metres.",
                ),
            ),
            Ask(
                "Did the signal test Einstein's theory? What was checked, and what limit did they "
                "get on the mass of the graviton?",
                M,
                (
                    "The mass and spin of the final black hole worked out from the early part "
                    "agree with those from the late part.",
                    "Letting the coefficients of the waveform's phase differ from the predicted "
                    "values gave no evidence of a violation.",
                    "The graviton's mass is below 1.2 x 10^-22 eV/c^2 (a Compton wavelength above "
                    "10^13 km).",
                    "That is better than the Solar System and binary pulsar bounds, but not than "
                    "model-dependent ones from galaxy clusters and weak lensing.",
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
            Ask(
                "Through what does membership raise pay, according to the paper, and how firm is "
                "the evidence for those channels?",
                M,
                (
                    "They point to access to government jobs.",
                    "They point to job qualifications or a higher professional title.",
                    "They point to a higher social rank.",
                    "Happiness, or life satisfaction, is not significant in the final regression.",
                    "The authors call the evidence only suggestive: limits of data and method "
                    "kept them from a formal mediation analysis.",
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
            Ask(
                "Rank the effects of size, binding affinity and cooperativity in this "
                "competition. What does it mean for the SSB protein's binding modes, and on what "
                "condition?",
                A,
                (
                    "Size matters most, then affinity, then cooperativity.",
                    "Halving the ligand's size does more than doubling its binding affinity.",
                    "The lower (smaller) modes are more effective at covering the single-stranded "
                    "DNA.",
                    "That holds if the modes have similar binding energies.",
                    "A full description of SSB would also need the rates at which it converts "
                    "between modes.",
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
            Ask(
                "When did novel publishing grow fastest, and does the paper's yearly rate fit its "
                "claim that output doubled? How many of these novels can still be bought?",
                M,
                (
                    "Growth was fastest between 1840 and 1855, about 5% a year.",
                    "1.05^15 is about 2.08, so a doubling in 15 years fits.",
                    "Between 1855 and 1900 growth was slower, about 2% a year.",
                    "Less than 1% of the novels are still in print, possibly as little as half a "
                    "percent.",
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
            Ask(
                "How many evaluations does the backward pass need compared with the forward pass? "
                "Is there anything about that number I should know before I quote it?",
                A,
                (
                    "In this version the backward pass needs somewhat fewer: a median ratio of "
                    "about 0.8.",
                    "That is for tolerances between 1e-5 and 1e-1.",
                    "Earlier versions of the paper said roughly half as many.",
                    "That was wrong because of a bug in the logging of the experiment, and the "
                    "figure was corrected.",
                ),
            ),
            Ask(
                "On the spirals, how much better is the latent ODE than the RNN, and how does the "
                "gap change with the number of observations?",
                M,
                (
                    "With 30 of 100 points the error (RMSE) is 0.1642 against 0.3937 for the RNN.",
                    "With 50 points it is 0.1502 against 0.3202.",
                    "With 100 points it is 0.1346 against 0.1813.",
                    "So the advantage is largest when observations are few: the RNN's error is "
                    "about 2.4 times as large at 30 points and about 1.35 times at 100.",
                ),
            ),
        ),
    ),
)

# Papers and questions that no way of answering was tried on, or written with in mind, before 36 was
# chosen. They are only for the last check of a way that did well on those above.
NEW_PAPERS = (
    TestPaper(
        "0709.1916",
        "Interaction ruling animal collective behaviour (starling flocks)",
        "ecology",
        (
            Ask(
                "What did the birds turn out to keep track of, and how could the authors "
                "tell that apart from keeping to a fixed distance?",
                N,
                (
                    "Each bird interacts with a fixed number of neighbours, six to seven on "
                    "average (6.5), and not with all those within a fixed distance.",
                    "They compared ten flocks that differed in density, measuring the range "
                    "both in birds and in metres.",
                    "The range counted in birds did not change with how spread out a flock "
                    "was (no correlation, P = 0.97).",
                    "The range in metres grew as flocks were more spread out (R^2 = 0.78, P = "
                    "0.00072).",
                ),
            ),
            Ask(
                "How do they get from photographs of where the birds are to a claim about "
                "which birds influence each other? What does that step rest on?",
                A,
                (
                    "A bird's nearest neighbours are seldom ahead of or behind it: the "
                    "arrangement depends on direction.",
                    "Birds far away from each other are spread evenly in all directions, as "
                    "if there were no interaction.",
                    "The range is the neighbour number at which the measure g falls to 1/3, "
                    "its value without interaction.",
                    "It rests on the assumption that the arrangement in space is an effect of "
                    "the interaction, so that the one can be read from the other.",
                ),
            ),
            Ask(
                "Why would following a fixed number of neighbours serve a flock better "
                "than a fixed distance? What is the evidence, and how strong is it?",
                M,
                (
                    "With a fixed distance, birds that get further apart than that no longer "
                    "interact, and stragglers are lost.",
                    "With a fixed number, the interaction is as strong in a sparse flock as "
                    "in a dense one.",
                    "In a simulated attack by a predator, flocks with a fixed distance mostly "
                    "broke up (most often into five parts), while those with a fixed number "
                    "most often stayed whole.",
                    "This part is a simple two-dimensional simulation, not a measurement of "
                    "real flocks under attack.",
                ),
            ),
            Ask(
                "Which flocks were studied, and which were thrown out along the way? "
                "Could that choice affect the result?",
                N,
                (
                    "Ten flocking events of starlings over a roost in Rome (Termini station), "
                    "in the winter of 2005 to 2006.",
                    "They come from about 500 recorded events, of which about 50 were usable.",
                    "Events were dropped when they were not in view of all cameras, too far "
                    "away or in bad light.",
                    "The ten were picked for sharp borders, strong cohesion and more than 400 "
                    "birds.",
                    "Flocks that were too dense were left out because the matching of birds "
                    "between photographs could not handle them.",
                ),
            ),
        ),
    ),
    TestPaper(
        "1508.05949",
        "Loophole-free violation of a Bell inequality",
        "quantum physics",
        (
            Ask(
                "What is a loophole in an experiment like this one, and which did earlier "
                "tests leave open?",
                N,
                (
                    "The locality loophole: the two sides could in principle communicate "
                    "their settings before the results are in.",
                    "The detection loophole: when some trials give no result, those that do "
                    "may not be a fair sample.",
                    "Experiments with photons far apart dealt with locality but lost too many "
                    "photons, which left the detection loophole open.",
                    "Others closed the detection loophole but not the locality loophole; none "
                    "had closed both at once.",
                ),
            ),
            Ask(
                "How does the setup make sure that neither side can know the other's "
                "setting in time?",
                M,
                (
                    "The two electron spins are about 1.3 km apart, which light needs about "
                    "4.27 microseconds to cross.",
                    "Each side picks its setting with its own fast random number generator, "
                    "in each trial.",
                    "Picking the setting and reading out the spin fit within that time (at "
                    "most 480 ns, then a readout of 3.7 microseconds).",
                    "The signal that the spins are entangled comes from a third place, too "
                    "far away for the random settings to influence it.",
                ),
            ),
            Ask(
                "How convincing is the result statistically? Why do they give two "
                "different p-values, and which should I go by?",
                A,
                (
                    "They found S = 2.42 with an uncertainty of 0.20, above the limit of 2, "
                    "in 245 trials.",
                    "The conventional analysis gives p = 0.019 and assumes independent "
                    "trials, a Gaussian distribution and settings that can't be predicted.",
                    "The complete analysis gives p = 0.039 and allows for memory of earlier "
                    "trials and partly predictable settings.",
                    "The authors say that the assumptions of the conventional analysis are "
                    "not justified here, so 0.039 is the one to go by.",
                ),
            ),
            Ask(
                "What does this rule out about the world, and what does it leave open?",
                X,
                (
                    "It speaks against local realist theories that accept that the generators "
                    "produce a free random bit in time and that results are final once "
                    "recorded.",
                    "No Bell test can exclude every local realist theory, as nobody can prove "
                    "when and where the random inputs and the results came into existence.",
                    "It also excludes models in which the inputs were fixed at most 690 ns "
                    "before they were recorded.",
                    "Larger distances or other sources of randomness, such as human choices, "
                    "could narrow down what is left.",
                ),
            ),
        ),
    ),
    TestPaper(
        "2307.03172",
        "Lost in the Middle",
        "language models",
        (
            Ask(
                "What goes wrong when a language model gets a long input, and how did "
                "they test it?",
                N,
                (
                    "Models do best when the needed information is at the start or the end of "
                    "the input, and worst when it is in the middle.",
                    "They asked questions along with a set of documents of which exactly one "
                    "holds the answer, and moved that one around.",
                    "They also varied how many documents there were (10, 20 and 30).",
                    "GPT-3.5-Turbo dropped by more than 20%, in the worst case below its "
                    "score without any documents (56.1%).",
                ),
            ),
            Ask(
                "I'm building a search assistant that hands documents to a model. What "
                "does the paper suggest I do, and what does that rest on?",
                M,
                (
                    "Going from 20 documents to more gained very little (about 1.5% for "
                    "GPT-3.5-Turbo and 1% for Claude-1.3).",
                    "The search kept finding more right documents, but the models stopped "
                    "getting better long before that.",
                    "Put the relevant documents near the start of the input (rerank them).",
                    "Pass on fewer documents when that is enough; more also cost time and money.",
                ),
            ),
            Ask(
                "Why does it happen? Which explanations did they try, and what did each "
                "one turn up?",
                A,
                (
                    "Encoder-decoder models hardly depend on position, but only for inputs as "
                    "short as those they were trained on.",
                    "Putting the question both before and after the data makes the look-up of "
                    "values near perfect but hardly changes the result with documents.",
                    "Training on instructions is not the cause: MPT-30B shows the same U "
                    "shape without it.",
                    "Of the Llama-2 models only the larger ones show the U shape; the 7B one "
                    "just favours the end.",
                ),
            ),
            Ask(
                "Do models with a longer context window cope better? And is simply "
                "looking up a value any easier for them?",
                M,
                (
                    "Where the input fits both, the version with the longer window does "
                    "almost exactly as well as the ordinary one.",
                    "The look-up task gives random keys and values as JSON and asks for the "
                    "value of one key.",
                    "Claude-1.3, in both versions, is almost perfect at it.",
                    "Others, such as GPT-3.5-Turbo and MPT-30B-Instruct, still do worst when "
                    "the key is in the middle.",
                ),
            ),
        ),
    ),
    TestPaper(
        "1807.03341",
        "Troubling Trends in Machine Learning Scholarship",
        "philosophy of science",
        (
            Ask(
                "What are the bad habits they describe? Give me an example of each from the paper.",
                N,
                (
                    "Passing off speculation as explanation, as with 'internal covariate "
                    "shift' in the batch normalization paper.",
                    "Not finding out where gains come from, as when tuning and not a new "
                    "architecture made the difference.",
                    "Mathiness, such as theorems that add an air of depth but do not support "
                    "the main claim (the Adam paper's convergence theorem, for one).",
                    "Misuse of language: suggestive names, technical terms used for something "
                    "else, and suitcase words.",
                ),
            ),
            Ask(
                "What do the authors mean by mathiness, and how is that different from "
                "simply having a lot of maths in a paper?",
                M,
                (
                    "Mathiness mixes formal and informal claims without making clear how they "
                    "are related.",
                    "The word comes from the economist Paul Romer.",
                    "Its forms are theorems put in for show, claims that are neither clearly "
                    "formal nor clearly informal, and loose appeals to theory such as the no "
                    "free lunch theorem.",
                    "Maths itself is essential when it is used clearly: they praise a paper "
                    "on counterfactual reasoning that has a lot of it.",
                ),
            ),
            Ask(
                "One could say that the field moves fast, so why slow it down? How do "
                "they answer that, and is the answer good enough?",
                A,
                (
                    "They grant that the breakthrough ImageNet paper left out ablations and "
                    "that waiting for them was perhaps not worth it.",
                    "They grant that high standards can hold up original ideas, and that in "
                    "economics publishing can take years.",
                    "They reply that much of today's culture is a result of the field's "
                    "success and not its cause: many papers behind it were careful "
                    "experiments.",
                    "They say the standards often take only a few extra days, and are strong "
                    "heuristics and not unbreakable rules.",
                ),
            ),
            Ask(
                "How far does this paper live up to its own standards? Look at what it "
                "offers as evidence.",
                X,
                (
                    "The authors say themselves that they do not give a full or balanced view.",
                    "The evidence is a set of chosen examples; there is no count that shows "
                    "the habits are becoming more common.",
                    "They label their account of the causes as speculation, which is what "
                    "they ask of others.",
                    "They name their own papers as guilty of the same habits.",
                    "They picked examples mostly from established researchers, to spare "
                    "junior ones.",
                ),
            ),
        ),
    ),
    TestPaper(
        "1711.08412",
        "Word Embeddings Quantify 100 Years of Gender and Ethnic Stereotypes",
        "social history",
        (
            Ask(
                "How can the positions of words in a model tell you anything about "
                "prejudice? Take me through the idea without formulas.",
                N,
                (
                    "Each word gets a position (a vector) learned from a large body of text, "
                    "and words with related meanings end up close together.",
                    "A word's bias is how much closer it is to the words for one group than "
                    "to the words for the other.",
                    "There is a separate model for each decade, so that changes over time can "
                    "be followed.",
                    "The measure is compared with outside facts, such as who worked in which "
                    "occupation according to the census.",
                ),
            ),
            Ask(
                "How do they know that their measure picks up something real?",
                M,
                (
                    "Across occupations it goes along with the share of women in them "
                    "(r-squared about .46).",
                    "Occupations that are about half women have about no bias.",
                    "The link with census data holds in each decade from 1910 to 1990, and is "
                    "much the same in all of them.",
                    "For adjectives it agrees with ratings that people gave in 1977 and 1990.",
                ),
            ),
            Ask(
                "Does the language just mirror who does which job, or is there more to "
                "it? What is the evidence?",
                A,
                (
                    "There is more to it: the bias is closer to people's stereotypes than to "
                    "the real share of women.",
                    "With both in one regression, the stereotype scores stay significant and "
                    "the share of women does not.",
                    "What the share of women leaves unexplained in the bias goes along with "
                    "what it leaves unexplained in the stereotype scores (correlation .65).",
                    "The scores come from workers on Mechanical Turk, who may not represent "
                    "the U.S. population.",
                ),
            ),
            Ask(
                "What changed in how Asian Americans were described, and can the authors "
                "say what caused it?",
                M,
                (
                    "Before 1950 the words closest to them were very negative ones used for "
                    "outsiders, such as barbaric, monstrous and cruel.",
                    "Later these gave way to today's stereotypes, such as sensitive, passive "
                    "and complacent.",
                    "The descriptions shift sharply in the 1960s and the 1980s, at the time "
                    "of the 1965 immigration law and of a growing second generation.",
                    "The words for outsiders lost their link with Asians steadily, also when "
                    "there was little immigration.",
                    "The study explores and measures; the authors say it does not pin down causes.",
                ),
            ),
        ),
    ),
)

# Harder papers, dense with technical language, that the rules in ``app.new_ways`` were not written
# with in mind. As with the ones above, nothing has to be calculated.
HARD_PAPERS = (
    TestPaper(
        "1311.4600",
        "Small gaps between primes",
        "number theory",
        (
            Ask(
                "What does this paper establish about gaps between primes, what was known before, "
                "and what is still only a guess?",
                N,
                (
                    "There are infinitely many pairs of neighbouring primes that are at most 600 "
                    "apart.",
                    "Zhang had been the first to give any finite bound, 70 million, and the "
                    "polymath project had brought it down to 4680.",
                    "If the Elliott-Halberstam conjecture is assumed, the bound falls to 12.",
                    "The same holds for more primes: for every number m there are infinitely "
                    "often m + 1 primes in an interval of bounded length.",
                    "The prime k-tuples conjecture itself, of which twin primes are a case, is "
                    "not known for any k above 1.",
                ),
            ),
            Ask(
                "What is the one new idea that gets past the barrier of earlier work, and why "
                "does it help so much?",
                A,
                (
                    "The weights that pick out promising numbers n may depend on the divisors of "
                    "each n + h_i separately, where the GPY method used only the divisors of "
                    "their product.",
                    "This beats the earlier weights by an arbitrarily large factor once k is "
                    "large enough.",
                    "The GPY method needs primes with a level of distribution above 1/2, and just "
                    "fails with what is known.",
                    "The new method works with any positive level of distribution, so the "
                    "Bombieri-Vinogradov theorem (every level below 1/2) is enough, without "
                    "Zhang's results.",
                    "The idea is not wholly new: Selberg had suggested such weights, and Goldston "
                    "and Yildirim had tried them in a more restricted form.",
                ),
            ),
            Ask(
                "How does the argument turn a statement about the quantity M_k into the bound of "
                "600? And which part of it rests on a machine?",
                X,
                (
                    "If the primes have level of distribution theta, at least theta times M_k "
                    "over 2, rounded up, of the numbers n + h_i are prime for infinitely many n.",
                    "M_105 is above 4 and theta can be taken just below 1/2, so the product is "
                    "above 1 and at least two of the numbers are prime.",
                    "There is an admissible set of 105 numbers whose largest and smallest differ "
                    "by 600, found by computer (Engelsma).",
                    "The bound on M_105 comes from the largest eigenvalue, about 4.002, of a "
                    "problem with 42 by 42 matrices, solved by machine.",
                    "The author says that 600 is not the best that can be had: more calculation, "
                    "or Zhang's ideas, should lower it.",
                ),
            ),
        ),
    ),
    TestPaper(
        "0708.4025",
        "Black holes as mirrors: quantum information in random subsystems",
        "theoretical physics",
        (
            Ask(
                "Why do the authors call an old black hole a mirror? What comes back out, and "
                "after how long?",
                M,
                (
                    "Old means past the half-way point: at least half of its initial entropy has "
                    "been radiated away.",
                    "Whatever k qubits are thrown in can be recovered once only a few more than k "
                    "qubits have come out as radiation.",
                    "It works because the inside is by then almost maximally entangled with the "
                    "radiation given off before, which the observer (Bob) has collected.",
                    "The time is of order k times the radius, or the radius times its logarithm "
                    "(r_S log r_S), whichever is larger.",
                    "It assumes that Bob has unlimited control over the radiation, and that the "
                    "black hole's dynamics keep information and mix it rapidly.",
                ),
            ),
            Ask(
                "What changes if the black hole is still young, and what does the paper add to "
                "what Don Page had already seen?",
                A,
                (
                    "Information thrown into a young black hole stays hidden until half of the "
                    "entropy has been radiated, and then comes out quickly.",
                    "At that point any k qubits of interest can be recovered almost at once, but "
                    "not more than k of them.",
                    "Page had found that information stays hidden until the half-way point and "
                    "then comes out at a constant rate.",
                    "Page followed the entanglement of the whole black hole with its "
                    "surroundings; this paper asks when a chosen, fixed amount of information can "
                    "be recovered.",
                    "What makes the step possible is the theory of quantum error correction (the "
                    "capacity of the quantum erasure channel), which came after Page's work.",
                ),
            ),
            Ask(
                "How shaky is the claim that the information gets scrambled fast enough, and why "
                "must it not happen any faster?",
                X,
                (
                    "Treating the inside as a random unitary transformation is not realistic, "
                    "because a typical one needs a circuit of exponential size.",
                    "Much smaller circuits (approximate 2-designs) encode well enough, and give a "
                    "scrambling time of order r_S log r_S.",
                    "The estimate rests on speculative assumptions about the dynamics at the "
                    "stretched horizon, as there is no full theory of quantum gravity to check it "
                    "with.",
                    "If it came out sooner, Bob could decode it, jump in and find a second copy, "
                    "which would be a verifiable cloning of a quantum state.",
                    "The lower limit from that argument is also of order r_S log r_S, so that the "
                    "two are only just compatible.",
                    "The no-cloning argument leaves out the time that Bob needs for decoding, "
                    "which may be very long.",
                ),
            ),
        ),
    ),
    TestPaper(
        "1203.5426",
        "The Energetic Costs of Cellular Computation",
        "cell biology and thermodynamics",
        (
            Ask(
                "How does a cell take stock of its surroundings here, and why does that cost "
                "energy?",
                N,
                (
                    "The cell estimates how much of a chemical (a ligand) there is around it.",
                    "A receptor switches between on and off as the chemical binds and lets go, "
                    "and while it is on it activates a protein inside the cell much faster.",
                    "The number of activated proteins is the cell's memory of the concentration, "
                    "and it is erased as the proteins are inactivated.",
                    "Erasing a memory costs energy, by Landauer's principle.",
                    "Without any energy use the number of activated proteins would say nothing "
                    "about the concentration.",
                ),
            ),
            Ask(
                "The power goes to zero as the memory is erased ever more slowly. So can a cell "
                "learn for free?",
                A,
                (
                    "No: the energy for one measurement, which is the power times the measuring "
                    "time, goes up as the erasure gets slower.",
                    "Slower erasure means a longer measuring time, and so less uncertainty about "
                    "the concentration.",
                    "With no erasure at all there is no steady state, and the theory no longer "
                    "applies.",
                    "The energy use is zero only when the activation rates in the on and off "
                    "state are equal, and then the uncertainty is infinite.",
                ),
            ),
            Ask(
                "How far does the story about dormant spores follow from the model, and what did "
                "the authors leave out?",
                X,
                (
                    "In one current model, spores add up a signal and germinate once a threshold "
                    "is reached, which matches the limit of almost no erasure (k1 near zero).",
                    "The authors suggest that spores may do so because energy is so scarce, and "
                    "not because it is the best strategy.",
                    "It is a suggestion from the model: the paper has no measurements on spores.",
                    "Only a constant concentration and steady states are treated, not signals "
                    "that change over time or gradients.",
                    "The network has two components and is simplified: proteins are taken to be "
                    "abundant, and saturation is ignored.",
                    "Better strategies, such as maximum likelihood, are said to be likely to need "
                    "more energy, but this is not worked out.",
                ),
            ),
        ),
    ),
    TestPaper(
        "0903.0544",
        "A constructive proof of the general Lovasz Local Lemma",
        "theory of algorithms",
        (
            Ask(
                "What does this algorithm do, and what was missing from Lovasz's lemma before it?",
                N,
                (
                    "The lemma says that all bad events can be avoided at once when each is "
                    "unlikely enough and depends on few of the others.",
                    "Its original argument only shows that such a choice exists, and gives no "
                    "efficient way to find it.",
                    "The algorithm starts with random values, picks any bad event that happens, "
                    "draws new values for only the variables of that event, and repeats until "
                    "none happens.",
                    "Earlier algorithms, from Beck's on, worked only under stricter conditions "
                    "than the lemma itself.",
                    "The new one covers almost all known uses: the events must be determined by "
                    "independent random variables.",
                ),
            ),
            Ask(
                "Redrawing the values for one event could break others again and again. Why does "
                "the process still end quickly?",
                A,
                (
                    "Each redraw is given a witness tree, which records the earlier redraws that "
                    "led to it.",
                    "The chance that a given tree appears is at most the product of the "
                    "probabilities of the events in it.",
                    "The trees are compared with a random branching process (Galton-Watson), "
                    "whose chances for the different trees add up to at most one.",
                    "So an event A is redrawn at most x(A)/(1 - x(A)) times on average, and the "
                    "total is at most the sum of these.",
                    "It does not matter which of the violated events is picked at each step.",
                ),
            ),
            Ask(
                "What do they pay for the parallel version and for the version without "
                "randomness, and what stays open?",
                X,
                (
                    "Both need slightly stronger limits on the probabilities, by a factor of 1 - "
                    "epsilon.",
                    "The parallel version then takes an expected number of steps that is only "
                    "logarithmic, of order 1/epsilon times the logarithm of the sum of x(A)/(1 - "
                    "x(A)).",
                    "The version without randomness also needs a constant limit on how many "
                    "others each event depends on, and conditional probabilities that can be "
                    "worked out in polynomial time.",
                    "It runs in polynomial time.",
                    "It is open whether the randomness can be removed when the number of "
                    "dependencies has no limit.",
                    "For the lopsided version of the lemma they found no effective way to run it "
                    "in parallel.",
                ),
            ),
        ),
    ),
    TestPaper(
        "1203.4026",
        "Is the dream solution of the continuum hypothesis attainable?",
        "philosophy of mathematics",
        (
            Ask(
                "What is a 'dream solution', and why does Hamkins think that nobody will ever "
                "find one?",
                M,
                (
                    "It has two steps: a new axiom that everyone finds obviously true, and then "
                    "an argument from it that the continuum hypothesis (CH) is true, or that it "
                    "is false.",
                    "Set theorists have long experience with worlds of sets in which CH holds and "
                    "others in which it fails, and both seem perfectly legitimate.",
                    "So as soon as a principle is seen to settle CH, it no longer looks obviously "
                    "true: success in the second step undermines the first.",
                    "CH can be switched on and off by moving to a larger universe (forcing), like "
                    "a light switch.",
                ),
            ),
            Ask(
                "What is the story with the darts meant to show, and is it a fair test of "
                "Hamkins's prediction?",
                A,
                (
                    "Freiling's axiom of symmetry: if every real number is given a countable set "
                    "of reals, there are two numbers of which neither lies in the other's set.",
                    "Two darts thrown one after the other are meant to make that obvious, as each "
                    "will almost surely miss the other's countable set.",
                    "The axiom turns out to be equivalent to CH being false, so it follows the "
                    "dream solution's two steps exactly.",
                    "It was not accepted: mathematicians objected that it takes for granted that "
                    "certain sets can be measured, knowing from experience how badly sets can "
                    "behave.",
                    "It is now mostly seen as another way of saying that CH is false, or as a "
                    "warning about sets that can't be measured.",
                    "What people thought of it is reported largely from Hamkins's own experience, "
                    "not from a survey.",
                ),
            ),
            Ask(
                "Is saying that CH is already settled an answer, or a way of giving up? What "
                "would change Hamkins's mind?",
                X,
                (
                    "On the multiverse view there are many universes of sets, each as real as the "
                    "others.",
                    "The answer to CH is then the detailed knowledge of where it holds and fails, "
                    "and how to bring about either.",
                    "This keeps the claim that sets are real and gives up the claim that there is "
                    "only one universe of them.",
                    "Others, such as Isaacson and Martin, hold that CH is a definite question, "
                    "from arguments that the universe of sets is unique.",
                    "Whoever claims a definite answer must also explain away, as an illusion, the "
                    "experience with worlds where the opposite holds.",
                ),
            ),
        ),
    ),
)

# Way D on what it had not been tried on: calculations, which it was held back from, and papers that
# no test had used. The sums were worked out from the papers' formulas before any model was asked.
CALCULATED_PAPERS = (
    TestPaper(
        "1203.5426",
        "The Energetic Costs of Cellular Computation",
        "biophysics",
        (
            Ask(
                "A receptor counts 200 binding events during one measurement, and nothing is lost "
                "downstream. Calculate by what percentage the cell's estimate of the concentration "
                "is typically off, with Berg and Purcell's strategy and with maximum likelihood. "
                "How many events would halve the error?",
                N,
                (
                    "Berg and Purcell: the squared relative error is 2 divided by the number of "
                    "binding events, 2/200 = 0.01, so the typical error is 10%.",
                    "Maximum likelihood halves the squared error, to 0.005, so the typical error "
                    "is about 7.1%, not 5%.",
                    "Maximum likelihood does better because it ignores the noise from ligands "
                    "coming off the receptor.",
                    "Halving the error takes four times as many events, 800.",
                ),
            ),
            Ask(
                "Take equal rates of switching on and off, each 10 times the rate k1 at which the "
                "protein is switched off again, next to no phosphorylation in the off state, and "
                "25 active proteins on average. Work out how much of the squared error in the "
                "concentration comes from the proteins and how much from the receptor. What does "
                "having 100 proteins change?",
                X,
                (
                    "The receptor is on half the time, and the difference in phosphorylation "
                    "rates (in units of k1) is about 50, because the mean is that difference times "
                    "one half.",
                    "The protein term is 25 / (0.25 x 50)^2 = 0.16.",
                    "The receptor term is 1 / (0.25 x (1 + 10 + 10)), about 0.19.",
                    "Together that is about 0.35, so the typical error is about 59%.",
                    "With 100 proteins the protein term falls to a quarter, 0.04, and the receptor "
                    "term stays, so the sum is about 0.23 (about 48%): more proteins can't remove "
                    "the receptor's own noise.",
                ),
            ),
        ),
    ),
    TestPaper(
        "0903.0544",
        "A constructive proof of the general Lovasz Local Lemma",
        "computer science",
        (
            Ask(
                "Colour the vertices of a hypergraph red or blue at random. Every edge has 10 "
                "vertices. Calculate how many other edges each edge may touch for this paper's "
                "algorithm to be guaranteed to work when every event gets the same x, and at most "
                "how many recolourings to expect with 1000 edges. How does that compare with "
                "Beck's algorithm?",
                A,
                (
                    "An edge ends up in one colour with probability 2 x 2^-10 = 1/512.",
                    "With d neighbours the condition is 1/512 <= x (1 - x)^d, and the best choice "
                    "is x = 1/(d + 1).",
                    "It holds up to d = 187 and fails at 188 (2^10 / (2e) is about 188.4, which "
                    "d + 1 may not exceed).",
                    "Each edge is expected to be recoloured at most x / (1 - x) = 1/187 times, so "
                    "1000 edges need at most about 5.3 recolourings.",
                    "Beck's threshold of roughly 2^(k/48) is about 1.2 here, so next to no overlap "
                    "between edges was allowed.",
                ),
            ),
            Ask(
                "Derive the bound x(A) / (1 - x(A)) on how often an event A is resampled, step by "
                "step.",
                X,
                (
                    "Every resampling of A gets a witness tree with A at its root, which records "
                    "the earlier resamplings that led to it, and different resamplings of A give "
                    "different trees. So the expected number is the sum over trees of the "
                    "probability that the tree occurs.",
                    "A given tree occurs with probability at most the product of the "
                    "probabilities of the events at its vertices, because each vertex uses fresh "
                    "random samples.",
                    "By the condition of the theorem, each of those probabilities is at most "
                    "x'(B) = x(B) times the product of (1 - x(C)) over the neighbours C of B.",
                    "A branching process (Galton-Watson) that adds each neighbour B, or the event "
                    "itself, as a child with probability x(B) makes a given tree with probability "
                    "(1 - x(A)) / x(A) times the product of the x' values.",
                    "The process makes only one tree at a time, so these probabilities add up to "
                    "at most 1, which gives the bound x(A) / (1 - x(A)).",
                ),
            ),
        ),
    ),
    TestPaper(
        "1311.4600",
        "Small gaps between primes",
        "number theory",
        (
            Ask(
                "Calculate the level of distribution of the primes that the argument needs for two "
                "primes with 5 shifts, for two with 105 shifts, and for three with 105 shifts. "
                "Which of these levels is known to hold, and what gap follows from each?",
                X,
                (
                    "At least theta times M_k / 2, rounded up, of the shifted numbers are prime, "
                    "so two primes need theta above 2 / M_k and three need theta above 4 / M_k.",
                    "With 5 shifts, M_5 is at least 1417255 / 708216, about 2.001, so theta must "
                    "be above about 0.999.",
                    "With 105 shifts, M_105 is at least about 4.002, so two primes need theta "
                    "above about 0.4997 (just under 1/2).",
                    "Three primes with 105 shifts need theta above about 0.9995.",
                    "Every theta below 1/2 is known (Bombieri-Vinogradov); levels near 1 are the "
                    "Elliott-Halberstam conjecture.",
                    "The gaps: at most 600 without any conjecture; with the conjecture at most 12 "
                    "between neighbouring primes, and at most 600 across three primes.",
                ),
            ),
        ),
    ),
    TestPaper(
        "0708.4025",
        "Black holes as mirrors: quantum information in random subsystems",
        "theoretical physics",
        (
            Ask(
                "Alice throws 20 qubits into a black hole. Calculate how many more qubits of "
                "radiation Bob needs for an error of about one in a million if the hole is past "
                "its half-way point. And how many in all if it is a young hole that holds 1000 "
                "qubits with hers?",
                M,
                (
                    "The fidelity falls short of one by no more than 2^-c, on average, when k + c "
                    "qubits have come out.",
                    "One in a million is about 2^-20, so c is 20.",
                    "Past the half-way point Bob needs k + c = 20 + 20 = 40 more qubits.",
                    "For the young hole the error halves with each qubit past (n + k) / 2 = 510, "
                    "so he needs 510 + 20 = 530 qubits in all, just past half of them.",
                    "The estimate takes for granted that the hole mixes its qubits thoroughly and "
                    "that Bob controls all the radiation.",
                ),
            ),
        ),
    ),
    TestPaper(
        "cond-mat/9910332",
        "Emergence of Scaling in Random Networks",
        "network science",
        (
            Ask(
                "In their model every new page makes 3 links. Calculate how many links a page "
                "added at step 100 has at step 10,000, and one added at step 2,500. When does the "
                "older one reach 60, and what share of all pages has more than 30 by then?",
                N,
                (
                    "A page's links grow with the square root of time: 3 times the square root of "
                    "(now / when it was added).",
                    "The page from step 100 has 3 x 10 = 30 links.",
                    "The page from step 2,500 has 3 x 2 = 6 links.",
                    "The older one reaches 60 at step 40,000: twice the links takes four times as "
                    "long.",
                    "The share with more than 30 links is 3^2 / 30^2 = 1%, whatever the time.",
                ),
            ),
            Ask(
                "Does the paper show that the rich getting richer is what gives real networks "
                "their hubs? How far would you trust that?",
                M,
                (
                    "The number of links follows a power law in the networks they looked at, with "
                    "exponents of 2.3 (actors), 2.1 (web), about 4 (power grid) and 3 (citations).",
                    "Their model has two ingredients, growth and preferential attachment, and "
                    "gives an exponent of about 2.9 when simulated and 3 when calculated.",
                    "Without preferential attachment the model loses the power law: big hubs "
                    "become exponentially rare.",
                    "Without growth the power law does not last: in the end every page is linked "
                    "to every other.",
                    "The plain model always gives 3, so other exponents need changes to it, such "
                    "as directed links; the authors grant that it can't explain everything.",
                    "It is not a direct test: how links of real networks grow over time could not "
                    "be checked yet, for want of data with dates.",
                    "The power grid is small (4,941 vertices), and its power law is less clear.",
                ),
            ),
        ),
    ),
    TestPaper(
        "1412.6980",
        "Adam: A Method for Stochastic Optimization",
        "machine learning",
        (
            Ask(
                "A weight sees the gradients 0.5 and then 0.1. Work out Adam's first two steps "
                "with the default settings, and what they would be without the bias correction.",
                M,
                (
                    "After the first gradient m = 0.05 and v = 0.00025; corrected they are 0.5 and "
                    "0.25.",
                    "The first step is therefore 0.001, the full stepsize, against the gradient.",
                    "After the second gradient m = 0.055 and v = 0.00025975; corrected they are "
                    "about 0.2895 and 0.1299.",
                    "The second step is about 0.00080.",
                    "Without the correction the steps are about 0.0032 and 0.0034, three to four "
                    "times as large, because v starts much too close to zero.",
                ),
            ),
            Ask(
                "A weight's gradient was zero for thousands of steps, and then one arrives. "
                "Calculate how big Adam's step is with the default settings, whether it matters "
                "how big the gradient is, and what a second decay rate of 0.99 would change.",
                A,
                (
                    "The step is alpha (1 - beta1) / sqrt(1 - beta2) = 0.001 x 0.1 / sqrt(0.001).",
                    "That is about 0.0032, a little over three times alpha.",
                    "The size of the gradient cancels out, as m grows with it and the square root "
                    "of v does too (as long as epsilon is negligible).",
                    "With beta2 = 0.99, sqrt(1 - beta2) equals 1 - beta1 (both 0.1), and the step "
                    "is alpha, 0.001.",
                    "This is the most extreme case of sparse gradients; usually a step is at most "
                    "about alpha.",
                ),
            ),
            Ask(
                "What do the authors really guarantee about Adam, and what do they only see in "
                "experiments?",
                X,
                (
                    "The guarantee is a bound on regret that grows like the square root of the "
                    "number of steps, so the average regret goes to zero.",
                    "It holds for convex functions with bounded gradients and bounded distances "
                    "between the parameters.",
                    "It also needs a stepsize that shrinks like 1 over the square root of time and "
                    "a first decay rate that itself fades away, which the default algorithm does "
                    "not have.",
                    "The authors say that the analysis does not cover non-convex problems such as "
                    "neural networks; there they report what they found in experiments.",
                    "In the experiments Adam did as well as or better than other methods on "
                    "logistic regression, multilayer and convolutional networks.",
                ),
            ),
        ),
    ),
    TestPaper(
        "0905.2292",
        "Information Causality as a Physical Principle",
        "quantum foundations",
        (
            Ask(
                "Suppose there were boxes with E = 0.75. Calculate their CHSH value S and whether "
                "it is beyond quantum physics. Then find how many levels of the pyramid are needed "
                "before one bit from Alice gives Bob more than one bit of information.",
                X,
                (
                    "S = 2 (1 + E) = 3.5, above the quantum limit of 2 + sqrt(2), about 3.41, and "
                    "below the 4 of a perfect (PR) box.",
                    "2 E^2 = 1.125 is above 1, so a tall enough pyramid must break Information "
                    "Causality.",
                    "With n levels Alice has 2^n bits, and Bob guesses any one of them right with "
                    "probability (1 + E^n) / 2.",
                    "One level gives about 0.91 bits and two levels about 0.97 bits, both still "
                    "below one.",
                    "Three levels (8 bits, right 71% of the time) give about 1.06 bits, so three "
                    "are needed.",
                ),
            ),
            Ask(
                "What does Information Causality say, and does it explain why quantum physics has "
                "the limits it has?",
                N,
                (
                    "If Alice sends Bob m ordinary bits, all that he can gain about data of hers "
                    "that he did not know is at most m bits, whatever they shared beforehand.",
                    "With m = 0 it is the rule that nothing can be signalled without a message.",
                    "Classical and quantum physics both obey it.",
                    "Every correlation that is stronger than the quantum (Tsirelson) limit of the "
                    "CHSH test breaks it.",
                    "With the strongest boxes one bit would let Bob read any one bit of Alice's "
                    "choice of data, though not all of them.",
                    "Whether it singles out exactly the quantum correlations is not known: some "
                    "below that limit may not be quantum and still obey it.",
                    "The authors suggest it as a basic principle of nature; that is a proposal, "
                    "not something they prove.",
                ),
            ),
        ),
    ),
)

# What a run asks about.
TESTED = CALCULATED_PAPERS

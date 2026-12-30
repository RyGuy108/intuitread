from app.services.wikilinks import LinkResolver, find_links, rewrite_for_export


def test_find_links() -> None:
    links = find_links("See [[Attention Is All You Need]] and [[paper:abc|that one]]. [[ ]]")
    assert [(link.target, link.label) for link in links] == [
        ("Attention Is All You Need", None),
        ("paper:abc", "that one"),
    ]


def test_resolver_by_title_and_id() -> None:
    resolver = LinkResolver([("abc", "Attention  Is All You Need"), ("def", "BERT")])
    assert resolver.resolve("attention is all you need") == "abc"
    assert resolver.resolve("paper:def") == "def"
    assert resolver.resolve("paper:zzz") is None
    assert resolver.links_to("compare [[bert]]", "def")


def test_a_link_can_name_a_page() -> None:
    exported = "Shown before [[Attention|(Vaswani et al., 2017, p. 3)]]."
    for target in ("paper:abc#3", "Attention#3"):
        text = f"Shown before [[{target}|(Vaswani et al., 2017, p. 3)]]."
        assert LinkResolver([("abc", "Attention")]).links_to(text, "abc")
        assert rewrite_for_export(text, {"abc": "Attention"}) == exported
    assert LinkResolver([("abc", "Paper #3")]).resolve("Paper #3") == "abc"


def test_rewrite_for_export_uses_safe_titles() -> None:
    text = "[[paper:abc|the paper]] and [[A/B: Testing?]]"
    assert (
        rewrite_for_export(text, {"abc": "Q: What?"}) == "[[Q What|the paper]] and [[A B Testing]]"
    )

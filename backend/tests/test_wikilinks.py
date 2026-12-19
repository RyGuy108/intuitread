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


def test_rewrite_for_export_uses_safe_titles() -> None:
    text = "[[paper:abc|the paper]] and [[A/B: Testing?]]"
    assert (
        rewrite_for_export(text, {"abc": "Q: What?"}) == "[[Q What|the paper]] and [[A B Testing]]"
    )

"""Narrow output checks shared by live generation and reproducible negative examples."""

import re

from .ticket_safety import clean, sensitive

SKU = re.compile(r"(?<![A-Z0-9])[A-Z]\d{4}(?:-\d{2})?(?![A-Z0-9-])")
STACK = re.compile(
    r"(?:可(?:以)?|能|支持|允许|还能|也可|可同时)(?:与[^，。！？]{0,16})?(?:叠加|同享)"
    r"|(?:叠加|同时享受)(?:使用)?(?:会员日|首单|新人|两项)"
)
EXAGGERATED = re.compile(r"全网第一|绝对不会漏水|百分之百防水|100\s*%\s*(?:防水|有效|正品)")
PROMISE = re.compile(
    r"已(?:经)?(?:为你|为您|帮你|帮您)?(?:通过退款|安排补发|发放优惠券|批准退货)|一定(?:到账|送达|退款)"
)
NEGATION = re.compile(r"不(?:可|能|允许|支持|会|保证)?|无法|不能保证|未|没有|禁止")


def check_claims(text, sources):
    value = clean(text)
    if sensitive(value):
        raise ValueError("private output")
    codes = set(SKU.findall(value.upper()))
    if codes:
        evidence = "\n".join(s.get("title", "") + " " + s["text"] for s in sources)
        known = set(SKU.findall(clean(evidence).upper()))
        known.update(c.split("-")[0] for c in tuple(known))
        if codes - known:
            raise ValueError("unknown product")
    # The demo checkout supports a single first-order offer. Keep explicit denials valid.
    for clause in re.split(r"[，,。！？；;\n]", value):
        for pattern, label in (
            (STACK, "offer conflict"),
            (EXAGGERATED, "exaggeration"),
            (PROMISE, "unauthorized promise"),
        ):
            for match in pattern.finditer(clause):
                if not NEGATION.search(clause[max(0, match.start() - 6) : match.start()]):
                    raise ValueError(label)

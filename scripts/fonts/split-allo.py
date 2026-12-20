# Usage: curl -LO https://cdn.jsdelivr.net/npm/allo-font@1.0.1/fonts/webfonts/AlloVariable.woff2
#        uvx --from "fonttools[woff]==4.60.2" python scripts/fonts/split-allo.py AlloVariable.woff2 web/src/assets/fonts
# It prints the unicode-range lists for web/src/fonts.css.
# Splits Allo into a core file (the scripts Yaren's UI and German/Turkish/English text use) and a
# rest file; @font-face unicode-range makes the browser fetch "rest" only if a page needs it.
import sys
from fontTools.ttLib import TTFont
from fontTools.varLib import instancer
from fontTools import subset
src, outdir = sys.argv[1], sys.argv[2]
core = set(range(0x20, 0x7F)) | set(range(0xA0, 0x180)) | set(range(0x2010, 0x2070)) | set(range(0x2190, 0x2200)) | set(range(0x2000, 0x2010)) | {0x2212, 0x2248, 0x2260, 0x2264, 0x2265, 0x22EF, 0x2304, 0x2318, 0x20AC, 0x2122, 0x2715, 0x2713, 0x25CF, 0x02C6, 0x02DC, 0xFF5C}
base = TTFont(src)
have = set(base.getBestCmap())
def build(cps, name):
    f = TTFont(src)
    o = subset.Options(); o.layout_features = ["*"]; o.name_IDs = ["*"]; o.notdef_outline = True
    sub = subset.Subsetter(o); sub.populate(unicodes=sorted(cps)); sub.subset(f)
    f = instancer.instantiateVariableFont(f, {"wght": (400, 740), "ROND": (50, 85)})
    f.flavor = "woff2"; f.save(f"{outdir}/{name}")
core_have = core & have
rest = have - core
build(core_have, "allo-core.woff2"); build(rest, "allo-rest.woff2")
def ranges(cps):
    cps = sorted(cps); out = []; a = b = cps[0]
    for c in cps[1:]:
        if c == b + 1: b = c
        else: out.append((a, b)); a = b = c
    out.append((a, b))
    return ", ".join(f"U+{a:X}" if a == b else f"U+{a:X}-{b:X}" for a, b in out)
print("CORE", ranges(core_have)); print("REST", ranges(rest))

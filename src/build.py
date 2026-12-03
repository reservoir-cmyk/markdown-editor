from base64 import b64encode
from hashlib import sha256
from pathlib import Path
import re
import sys

work = Path(__file__).resolve().parent
output = Path(sys.argv[1]) if len(sys.argv) > 1 else work.parent / "outputs" / "markdown-editor.html"


def fail(message):
    raise SystemExit(f"build.py: error: {message}")


def read(name):
    return (work / name).read_text(encoding="utf-8")


template = read("shell.html")
styles = "\n" + read("style.css")
export_styles = "\n" + read("export.css")
scripts = {
    "__I18N__": "\n" + read("i18n.js"),
    "__MARKDOWN__": "\n" + read("markdown.js"),
    "__EDITOR__": "\n" + read("editor.js"),
    "__NAVIGATION__": "\n" + read("navigation.js"),
    "__EDIT_TOOLS__": "\n" + read("edit-tools.js"),
    "__REFERENCE__": "\n" + read("reference.js"),
    "__EXPORT__": "\n" + read("export.js"),
}
fragments = {
    "__SEARCH_PANEL__": read("search-panel.html"),
    "__TABLE_DIALOG__": read("table-dialog.html"),
    "__REFERENCE_DIALOG__": read("reference.html"),
}

for source in scripts.values():
    if re.search(r"</script|<!--", source, re.IGNORECASE):
        fail("a script source contains '</script' or '<!--', which cannot be inlined safely")
if any("</style" in style.lower() for style in (styles, export_styles)):
    fail("a style source contains '</style', which cannot be inlined safely")

hashes = " ".join(
    "'sha256-" + b64encode(sha256(source.encode("utf-8")).digest()).decode("ascii") + "'"
    for source in scripts.values()
)
values = {"__STYLES__": styles, "__EXPORT_STYLES__": export_styles, "__SCRIPT_HASHES__": hashes, **scripts, **fragments}

# Every placeholder must appear exactly once in the template, and no source
# may contain a placeholder string: re.sub replaces template text only, so a
# placeholder inside a source would otherwise survive into the output (or be
# mistaken for one) without any sign that something went wrong.
for placeholder in values:
    count = template.count(placeholder)
    if count != 1:
        fail(f"placeholder {placeholder} appears {count} times in shell.html (expected exactly 1)")
for name, source in [("style.css", styles), ("export.css", export_styles),
                     *[(key, value) for key, value in scripts.items()],
                     *[(key, value) for key, value in fragments.items()]]:
    for placeholder in values:
        if placeholder in source:
            fail(f"source {name} contains the placeholder string {placeholder}; refusing to build")

placeholders = "|".join(re.escape(key) for key in values)
html = re.sub(placeholders, lambda match: values[match[0]], template)

for placeholder in values:
    if placeholder in html:
        fail(f"placeholder {placeholder} is still present in the generated HTML")

# The CSP must name the hash of every inline script actually in the output,
# in order, so a stale or hand-edited hash fails the build instead of
# silently breaking (or weakening) the policy in the browser.
bodies = re.findall(r"<script>(.*?)</script>", html, re.DOTALL)
if len(bodies) != len(scripts):
    fail(f"generated HTML has {len(bodies)} inline scripts (expected {len(scripts)})")
actual = [
    "'sha256-" + b64encode(sha256(body.encode("utf-8")).digest()).decode("ascii") + "'"
    for body in bodies
]
csp = re.search(r"script-src ([^;]+);", html)
declared = csp.group(1).split() if csp else []
if declared != actual:
    fail("CSP script-src hashes do not match the inline scripts in the generated HTML")

output.write_text(html, encoding="utf-8")

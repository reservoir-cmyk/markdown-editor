from base64 import b64encode
from hashlib import sha256
from pathlib import Path
import re
import sys

work = Path(__file__).resolve().parent
output = Path(sys.argv[1]) if len(sys.argv) > 1 else work.parent / "outputs" / "markdown-editor.html"
template = (work / "shell.html").read_text(encoding="utf-8")
styles = "\n" + (work / "style.css").read_text(encoding="utf-8")
export_styles = "\n" + (work / "export.css").read_text(encoding="utf-8")
scripts = {
    "__I18N__": "\n" + (work / "i18n.js").read_text(encoding="utf-8"),
    "__MARKDOWN__": "\n" + (work / "markdown.js").read_text(encoding="utf-8"),
    "__EDITOR__": "\n" + (work / "editor.js").read_text(encoding="utf-8"),
    "__NAVIGATION__": "\n" + (work / "navigation.js").read_text(encoding="utf-8"),
    "__EDIT_TOOLS__": "\n" + (work / "edit-tools.js").read_text(encoding="utf-8"),
    "__FOCUS_MODE__": "\n" + (work / "focus-mode.js").read_text(encoding="utf-8"),
    "__REFERENCE__": "\n" + (work / "reference.js").read_text(encoding="utf-8"),
    "__EXPORT__": "\n" + (work / "export.js").read_text(encoding="utf-8"),
}
fragments = {
    "__SEARCH_PANEL__": (work / "search-panel.html").read_text(encoding="utf-8"),
    "__TABLE_DIALOG__": (work / "table-dialog.html").read_text(encoding="utf-8"),
    "__REFERENCE_DIALOG__": (work / "reference.html").read_text(encoding="utf-8"),
}

for source in scripts.values():
    assert not re.search(r"</script|<!--", source, re.IGNORECASE)
assert all("</style" not in style.lower() for style in (styles, export_styles))

hashes = " ".join(
    "'sha256-" + b64encode(sha256(source.encode("utf-8")).digest()).decode("ascii") + "'"
    for source in scripts.values()
)
values = {"__STYLES__": styles, "__EXPORT_STYLES__": export_styles, "__SCRIPT_HASHES__": hashes, **scripts, **fragments}
placeholders = "|".join(re.escape(key) for key in values)
html = re.sub(placeholders, lambda match: values[match[0]], template)
output.write_text(html, encoding="utf-8")

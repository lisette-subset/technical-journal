#!/usr/bin/env python3
"""Export a Dendron Markdown note into a Hugo Page Bundle with local assets."""

import argparse
import datetime
import pathlib
import re
import shutil
import sys
import urllib.parse

MD_IMAGE_RE = re.compile(r'!\[([^\]]*)\]\(([^)\s]+)(?:\s+"([^"]*)")?\)')
WIKI_IMAGE_RE = re.compile(r'!\[\[([^\]|]+)(?:\|([^\]]+))?\]\]')
FRONTMATTER_RE = re.compile(r"^---\s*\n(.*?)\n---\s*\n?", re.DOTALL)


def find_vault_root(note_path: pathlib.Path, explicit_vault: str | None) -> pathlib.Path:
    """Locate the Dendron vault root (directory containing dendron.yml)."""
    if explicit_vault:
        return pathlib.Path(explicit_vault).expanduser().resolve()
    for parent in [note_path.parent, *note_path.parents]:
        if (parent / "dendron.yml").exists():
            return parent
    return note_path.parent


def resolve_image(
    raw_target: str, note_dir: pathlib.Path, vault_root: pathlib.Path
) -> pathlib.Path | None:
    """Resolve a Dendron image path against the note directory or vault root."""
    decoded = urllib.parse.unquote(raw_target.strip())
    stripped = decoded.lstrip("/")
    candidates = [
        note_dir / decoded,
        vault_root / stripped,
        vault_root / "assets" / stripped,
        vault_root / "assets" / "images" / pathlib.Path(stripped).name,
    ]
    for candidate in candidates:
        if candidate.is_file():
            return candidate
    return None


def convert_frontmatter(text: str, fallback_title: str) -> tuple[str, str]:
    """Normalize Dendron YAML frontmatter into clean Hugo frontmatter."""
    match = FRONTMATTER_RE.match(text)
    if not match:
        today = datetime.date.today().isoformat()
        fm = f'---\ntitle: "{fallback_title}"\ndate: {today}\n---\n\n'
        return fm, text

    raw_fm = match.group(1)
    body = text[match.end() :]
    meta: dict[str, str] = {}
    for line in raw_fm.splitlines():
        if ":" in line and not line.startswith((" ", "\t", "-")):
            key, val = line.split(":", 1)
            meta[key.strip()] = val.strip()

    title = meta.get("title", f'"{fallback_title}"')
    date_val = meta.get("date")
    if not date_val and "created" in meta:
        try:
            ms = int(meta["created"])
            date_val = datetime.datetime.fromtimestamp(
                ms / 1000, tz=datetime.timezone.utc
            ).strftime("%Y-%m-%d")
        except ValueError:
            date_val = datetime.date.today().isoformat()
    if not date_val:
        date_val = datetime.date.today().isoformat()

    lines = ["---", f"title: {title}", f"date: {date_val}"]
    if "draft" in meta:
        lines.append(f"draft: {meta['draft']}")
    lines.append("---")
    return "\n".join(lines) + "\n\n", body


def ensure_section_indexes(
    content_root: pathlib.Path, section_dir: pathlib.Path, dry_run: bool
) -> None:
    """Create missing _index.md files for intermediate directories so Hugo nests them."""
    rel_parts = section_dir.relative_to(content_root).parts
    current = content_root
    for part in rel_parts:
        current = current / part
        index_file = current / "_index.md"
        if not index_file.exists():
            title = part.replace("-", " ").replace("_", " ").title()
            if dry_run:
                print(f"[dry-run] Would create section index {index_file}")
            else:
                current.mkdir(parents=True, exist_ok=True)
                index_file.write_text(f'---\ntitle: "{title}"\n---\n', encoding="utf-8")
                print(f"  Created section index: {index_file}")


def export_note(
    note_path: pathlib.Path,
    repo_root: pathlib.Path,
    vault_root: pathlib.Path,
    section: str,
    slug: str,
    dry_run: bool,
) -> None:
    """Export a single Dendron note and its referenced images to a Hugo Page Bundle."""
    content_root = repo_root / "content"
    section_dir = content_root / section
    bundle_dir = section_dir / slug
    raw_text = note_path.read_text(encoding="utf-8")
    fallback_title = slug.replace("-", " ").title()
    frontmatter, body = convert_frontmatter(raw_text, fallback_title)

    copies: list[tuple[pathlib.Path, pathlib.Path]] = []
    used_names: dict[str, pathlib.Path] = {}

    def register_copy(src: pathlib.Path) -> str:
        name = src.name
        if name in used_names and used_names[name] != src:
            stem, suffix = src.stem, src.suffix
            idx = 1
            while f"{stem}-{idx}{suffix}" in used_names:
                idx += 1
            name = f"{stem}-{idx}{suffix}"
        used_names[name] = src
        dst = bundle_dir / name
        if (src, dst) not in copies:
            copies.append((src, dst))
        return name

    def replace_md_image(match: re.Match[str]) -> str:
        alt, target, title = match.group(1), match.group(2), match.group(3)
        if re.match(r"^(https?:)?//|^data:", target, re.IGNORECASE):
            return match.group(0)
        src = resolve_image(target, note_path.parent, vault_root)
        if not src:
            print(f"Warning: image not found for '{target}'", file=sys.stderr)
            return match.group(0)
        filename = register_copy(src)
        title_part = f' "{title}"' if title else ""
        return f"![{alt}]({filename}{title_part})"

    def replace_wiki_image(match: re.Match[str]) -> str:
        target = match.group(1).strip()
        alt = (match.group(2) or "").strip()
        src = resolve_image(target, note_path.parent, vault_root)
        if not src:
            print(f"Warning: wikilink image not found for '{target}'", file=sys.stderr)
            return match.group(0)
        filename = register_copy(src)
        return f"![{alt}]({filename})"

    body = MD_IMAGE_RE.sub(replace_md_image, body)
    body = WIKI_IMAGE_RE.sub(replace_wiki_image, body)

    if dry_run:
        ensure_section_indexes(content_root, section_dir, dry_run=True)
        print(f"[dry-run] Would write {bundle_dir / 'index.md'}")
        for src, dst in copies:
            print(f"[dry-run] Would copy {src} -> {dst}")
        return

    ensure_section_indexes(content_root, section_dir, dry_run=False)
    bundle_dir.mkdir(parents=True, exist_ok=True)
    (bundle_dir / "index.md").write_text(frontmatter + body.lstrip("\n"), encoding="utf-8")
    for src, dst in copies:
        shutil.copy2(src, dst)

    print(f"Exported: {bundle_dir / 'index.md'}")
    for src, dst in copies:
        print(f"  Copied: {src} -> {dst}")


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Export a Dendron note to a Hugo Page Bundle with local images."
    )
    parser.add_argument("note", help="Path to the Dendron .md note")
    parser.add_argument("--vault", help="Path to Dendron vault root (auto-detected if omitted)")
    parser.add_argument("--section", default="posts", help="Target section under content/ (default: posts)")
    parser.add_argument("--slug", help="Bundle folder name (default: last dot-segment of note filename)")
    parser.add_argument("--dry-run", action="store_true", help="Preview actions without writing files")
    args = parser.parse_args()

    note_path = pathlib.Path(args.note).expanduser().resolve()
    if not note_path.is_file():
        sys.exit(f"Error: note not found: {note_path}")

    repo_root = pathlib.Path(__file__).resolve().parent.parent
    vault_root = find_vault_root(note_path, args.vault)
    slug = args.slug or note_path.stem.split(".")[-1]

    export_note(note_path, repo_root, vault_root, args.section, slug, args.dry_run)


if __name__ == "__main__":
    main()

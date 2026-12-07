#!/usr/bin/env python3
"""Install/update Herdr Chat Plus files, or diagnose an existing installation."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
from datetime import datetime

ROOT = Path(__file__).resolve().parents[1]
PROJECT = json.loads((ROOT/'package.json').read_text(encoding='utf-8'))
MODS = PROJECT['herdr']['mods']

def files():
    result = [Path('layouts/chat.json'), Path('layouts/chat.svg'),
              Path('themes/chat-one-dark.json'), Path('themes/chat-one-light.json'),
              Path('themes/chat-catppuccin-mocha.json'), Path('themes/chat-catppuccin-latte.json')]
    for name in MODS:
        for path in sorted((ROOT / 'mods' / name).rglob('*')):
            if path.is_file() and (path.suffix in ('.js', '.svg') or path.name in ('mod.json', 'LICENSE')):
                result.append(path.relative_to(ROOT))
    return result

def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest() if path.is_file() else None

def matches(path, home):
    # 使用 POSIX 路径比较，避免 Windows 下反斜杠导致跳过 layouts/chat.json 的结构校验
    if path.as_posix() != 'layouts/chat.json':
        return digest(ROOT/path) == digest(home/path)
    # Herdr rewrites personal layout JSON after clicks/layout.set. Compare
    # required routing, not whitespace, preview metadata or runtime focus color.
    try:
        tree = json.loads((home/path).read_text(encoding='utf-8'))
        nodes = {}
        def walk(node):
            nodes[node.get('id')] = node
            for child in node.get('children', []):
                walk(child)
        walk(tree)
        header = nodes['main']['content']['pane']['header']
        return (tree.get('type') == 'column'
                and 'workspace' in nodes and 'brand' not in nodes
                and header['content']['mod'] == 'chat-pane' and header['height'] == 44
                and nodes['tabs']['content']['mod'] == 'chat-tabs'
                and nodes['spaces']['content']['mod'] == 'spaces-chat'
                and nodes['agents']['content']['mod'] == 'agents-chat'
                and nodes['conversation-view']['type'] == 'stack'
                and nodes['conversation-chat']['content']['mod'] == 'chat'
                and nodes['conversation-chat']['content']['props']['presentation'] is True
                and nodes['conversation-header']['content']['mod'] == 'chat-pane'
                and nodes['chat-preview']['content']['mod'] == 'chat-preview')
    except (OSError, ValueError, KeyError, TypeError):
        return False

def cli():
    local_app_data = os.environ.get('LOCALAPPDATA')
    candidates = [
        shutil.which('herdr-app'),
        shutil.which('herdr-app.exe'),
        str(Path(local_app_data)/'Programs/herdr-app/herdr-app.exe') if local_app_data else None,
        str(Path.home()/'.local/bin/herdr-app'),
        '/Applications/Agents/Herdr.app/Contents/MacOS/Herdr',
        '/Applications/Herdr.app/Contents/MacOS/Herdr',
    ]
    return next((path for path in candidates if path and Path(path).is_file()), None)

def run(command, home, check=True):
    return subprocess.run(command, env={**os.environ, 'HERDR_APP_HOME': str(home)}, check=check)

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--home', type=Path, default=Path(os.environ.get('HERDR_APP_HOME', str(Path.home()/'.config/herdr-app'))))
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--install', action='store_true', help='fresh install; refuse existing Chat layout/mod names')
    mode.add_argument('--update', action='store_true', help='back up and replace only Herdr Chat Plus files, validate, then select chat')
    mode.add_argument('--diagnose', action='store_true', help='read-only version/file/status checks')
    args = parser.parse_args()
    home = args.home.expanduser().resolve()
    binary = cli()
    if not binary:
        parser.error('Herdr App was not found. Install/start it once, then run this script again.')
    run([binary, '--version'], home)
    if args.diagnose:
        mismatches = [str(path) for path in files() if not matches(path, home)]
        for path in mismatches:
            print('MISSING OR DIFFERENT:', path)
        if not mismatches:
            print('All Herdr Chat Plus layout/mod files match this checkout.')
        run([binary, 'status'], home, check=False)
        return 1 if mismatches else 0
    if not (args.install or args.update):
        print('Would install/update', len(files()), 'files in', home)
        print('Use --install for a fresh install, --update for file-only updates, or --diagnose for read-only checks.')
        return 0
    if args.install:
        occupied = [path for path in [Path('layouts/chat.json'), Path('layouts/chat.svg'),
                     *[Path('mods')/name for name in MODS]] if (home/path).exists()]
        if occupied:
            parser.error('Chat names already exist: '+', '.join(map(str, occupied))+'. Use --update to replace only the layout/mod files with backups.')
    # Validate source against the installed runtime before touching the installed files.
    for name in MODS:
        run([binary, 'check', str(ROOT/'mods'/name)], home)
    keyfile = home/'keys.json'
    keys = json.loads(keyfile.read_text(encoding='utf-8')) if keyfile.is_file() else {}
    global_keys = keys.setdefault('global', {})
    key = 'cmd-shift-n' if sys.platform == 'darwin' else 'ctrl-shift-n'
    aliases = (key, 'secondary-shift-n')
    conflict = any(k in global_keys and global_keys[k] != 'mod.open:chat' for k in aliases)
    backup = home/'backups'/('herdr-chat-plus-'+datetime.now().strftime('%Y%m%d-%H%M%S-%f'))
    backup.mkdir(parents=True, exist_ok=False)
    for path in files():
        target = home/path
        if target.exists():
            saved = backup/path
            saved.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(target, saved)
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(ROOT/path, target)
    if conflict:
        print('Kept your existing new-chat shortcut binding; use the sidebar New Chat button.')
    elif not any(k in global_keys for k in aliases):
        if keyfile.exists():
            shutil.copy2(keyfile, backup/'keys.json')
        global_keys[key] = 'mod.open:chat'
        keyfile.write_text(json.dumps(keys, indent=2, ensure_ascii=False)+'\n', encoding='utf-8')
    for name in MODS:
        run([binary, 'check', str(home/'mods'/name)], home)
    run([binary, 'do', 'layout.switch', json.dumps({'name':'chat'})], home)
    run([binary, 'status'], home)
    print('Backup:', backup)
    print('Updated. Supported Claude/Codex terminals now show Chat / TUI, even before a chat exists.')
    print('Only layout/mod files and a non-conflicting shortcut were installed. Existing sessions and Chat bindings were not changed.')
    return 0

if __name__ == '__main__':
    sys.exit(main())

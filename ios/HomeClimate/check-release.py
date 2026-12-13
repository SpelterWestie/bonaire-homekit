#!/usr/bin/env python3
"""Checks a built HomeClimate.app for the things App Store Connect refuses an upload without.

    python3 -I check-release.py path/to/HomeClimate.app [--icon PNG] [--min-sdk 26] [--entitlements FILE]

CI runs it on an unsigned Release build (.github/workflows/ios.yml). ops/ios-release.sh runs it on
the archive before uploading, with --min-sdk and the signed app's entitlements. It only reads.
Standard library only, and Python 3.9 or later, so the python3 that comes with Xcode runs it.
"""

import argparse
import plistlib
import re
import struct
import sys
from pathlib import Path

USER_DEFAULTS = 'NSPrivacyAccessedAPICategoryUserDefaults'
IPAD_ORIENTATIONS = {
    'UIInterfaceOrientationPortrait',
    'UIInterfaceOrientationPortraitUpsideDown',
    'UIInterfaceOrientationLandscapeLeft',
    'UIInterfaceOrientationLandscapeRight',
}


def load_plist(path):
    with open(path, 'rb') as f:
        return plistlib.load(f)


def png_facts(path):
    """(width, height, has_alpha) of a PNG, read from its chunks."""
    data = Path(path).read_bytes()
    if data[:8] != b'\x89PNG\r\n\x1a\n' or data[12:16] != b'IHDR':
        raise ValueError('not a PNG')
    width, height = struct.unpack('>II', data[16:24])
    color_type = data[25]
    alpha = color_type in (4, 6)  # grey + alpha, RGBA
    pos = 8
    while pos + 8 <= len(data):
        length, kind = struct.unpack('>I4s', data[pos:pos + 8])
        if kind == b'tRNS':  # transparency for palette, grey or RGB images
            alpha = True
        if kind == b'IEND':
            break
        pos += 12 + length
    return width, height, alpha


def main(argv=None):
    parser = argparse.ArgumentParser(description='Check a built app before uploading it.')
    parser.add_argument('app', type=Path, help='path to HomeClimate.app')
    parser.add_argument('--min-sdk', type=int, default=None,
                        help='fail unless built with this iOS SDK major version or later')
    parser.add_argument('--entitlements', type=Path, default=None,
                        help="the signed app's entitlements as a plist (codesign -d --entitlements - --xml)")
    parser.add_argument('--icon', type=Path, default=None,
                        help='the 1024 px source icon: App Store Connect refuses one with transparency')
    args = parser.parse_args(argv)

    results = []

    def check(ok, label, detail=''):
        results.append(bool(ok))
        line = ('PASS  ' if ok else 'FAIL  ') + label
        print(line + (' — ' + detail if detail else ''))

    app = args.app
    info_path = app / 'Info.plist'
    if not info_path.is_file():
        print(f'FAIL  {info_path} not found: pass the path of the built .app')
        return 1
    try:
        info = load_plist(info_path)
    except Exception as e:  # noqa: BLE001 (any parse error is a failed check)
        print(f'FAIL  Info.plist does not parse: {e}')
        return 1

    version = str(info.get('CFBundleShortVersionString', ''))
    build = str(info.get('CFBundleVersion', ''))
    check(re.fullmatch(r'\d+(\.\d+){0,2}', version), 'version is one to three numbers',
          version or 'missing')
    check(re.fullmatch(r'\d+(\.\d+){0,2}', build), 'build number is one to three numbers',
          build or 'missing')

    check(info.get('ITSAppUsesNonExemptEncryption') is False,
          'export compliance answered in Info.plist (no non-exempt encryption)',
          repr(info.get('ITSAppUsesNonExemptEncryption')))
    check(str(info.get('NSHomeKitUsageDescription', '')).strip(),
          'Apple Home permission text (NSHomeKitUsageDescription)')
    check('UILaunchScreen' in info or 'UILaunchStoryboardName' in info, 'launch screen')
    check(info.get('MinimumOSVersion'), 'minimum iOS version', str(info.get('MinimumOSVersion')))

    families = info.get('UIDeviceFamily') or [1]
    icon_keys = ['CFBundleIcons'] + (['CFBundleIcons~ipad'] if 2 in families else [])
    for key in icon_keys:
        name = ((info.get(key) or {}).get('CFBundlePrimaryIcon') or {}).get('CFBundleIconName')
        check(name == 'AppIcon', f'app icon compiled ({key})',
              name or 'missing: the AppIcon set has no image')
    check((app / 'Assets.car').is_file(), 'asset catalog compiled (Assets.car)')
    if args.icon is not None:
        try:
            width, height, alpha = png_facts(args.icon)
        except (OSError, ValueError, struct.error) as e:
            check(False, 'source icon is a PNG', f'{args.icon}: {e}')
        else:
            check((width, height) == (1024, 1024), 'source icon is 1024 × 1024', f'{width} × {height}')
            check(not alpha, 'source icon has no transparency or alpha channel')
    if 2 in families:
        ipad = set(info.get('UISupportedInterfaceOrientations~ipad') or [])
        check(IPAD_ORIENTATIONS <= ipad or info.get('UIRequiresFullScreen') is True,
              'iPad supports all four orientations (needed for multitasking)')

    manifest_path = app / 'PrivacyInfo.xcprivacy'
    if manifest_path.is_file():
        try:
            manifest = load_plist(manifest_path)
        except Exception as e:  # noqa: BLE001
            check(False, 'privacy manifest parses', str(e))
        else:
            check(manifest.get('NSPrivacyTracking') is False, 'privacy manifest: no tracking')
            reasons = {
                entry.get('NSPrivacyAccessedAPIType'): entry.get('NSPrivacyAccessedAPITypeReasons') or []
                for entry in manifest.get('NSPrivacyAccessedAPITypes') or []
            }
            check('CA92.1' in reasons.get(USER_DEFAULTS, []),
                  'privacy manifest declares UserDefaults (CA92.1)')
    else:
        check(False, 'privacy manifest in the app (PrivacyInfo.xcprivacy)', 'missing')

    sdk = str(info.get('DTSDKName', ''))
    match = re.fullmatch(r'iphoneos(\d+)(\.\d+)*', sdk)
    if args.min_sdk is not None:
        ok = bool(match) and int(match.group(1)) >= args.min_sdk
        check(ok, f'built with the iOS {args.min_sdk} SDK or later (Xcode {args.min_sdk}+)',
              sdk or 'unknown SDK')
    else:
        print(f'INFO  built with {sdk or "an unknown SDK"}')

    if args.entitlements is not None:
        try:
            entitlements = load_plist(args.entitlements)
        except Exception as e:  # noqa: BLE001
            check(False, 'entitlements parse', str(e))
        else:
            check(entitlements.get('com.apple.developer.homekit') is True,
                  'signed with the HomeKit entitlement')

    passed = sum(results)
    print(f'\n{passed}/{len(results)} checks passed')
    return 0 if all(results) else 1


if __name__ == '__main__':
    sys.exit(main())

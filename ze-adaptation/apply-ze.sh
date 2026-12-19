#!/bin/bash
# apply-ze.sh — install RAX3000Ze adaptation into a cloned
# zte-e2631-openwrt repo + its bootstrapped OpenWrt base tree.
# Run from the repo root AFTER `make bootstrap` (base tree present).
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(pwd)"
TREE="${E2631_TREE:-$REPO/../openwrt}"

[ -d "$TREE/target/linux/sanechips" ] || { echo "base tree not found at $TREE — run make bootstrap first"; exit 1; }

# 1. board DTS
cp "$HERE/overlay/target/linux/sanechips/dts/zx279128s-cmcc-rax3000ze.dts" \
   "$TREE/target/linux/sanechips/dts/"

# 2. device recipe: copy Makefile.ze and include it before BuildImage
cp "$HERE/overlay/target/linux/sanechips/image/Makefile.ze" \
   "$TREE/target/linux/sanechips/image/"
MK="$TREE/target/linux/sanechips/image/Makefile"
grep -q "Makefile.ze" "$MK" || \
  sed -i.bak 's|^\$(eval \$(call BuildImage))|include $(TOPDIR)/target/linux/sanechips/image/Makefile.ze\n$(eval $(call BuildImage))|' "$MK"

# 2b. board.d network case for Ze (WAN=switch port0, LAN=ports1-3)
NET="$TREE/target/linux/sanechips/base-files/etc/board.d/02_network"
if [ -f "$NET" ] && ! grep -q "cmcc,rax3000ze" "$NET"; then
  sed -i.bak 's|^\*)|cmcc,rax3000ze)\n\tucidef_set_interface lan device "lan1 lan2 lan3" ipaddr "192.168.10.1"\n\tucidef_set_interface_wan "wan"\n\t;;\n*)|' "$NET"
fi

# 2c. Drop vendored luci-app-homeproxy: its kconfig dependency cycle with
#     sing-box variants breaks .config generation unless explicitly =m-set
#     (upstream e2631.config does that). Ze ships no proxy plugins; removing
#     the package breaks the cycle for any config and skips the sing-box
#     compile. Nothing in the overlay depends on it.
rm -rf "$TREE/package/luci/luci-app-homeproxy"
# the luci/packages FEEDS carry their own copies (bootstrap clones them);
# remove sources + installed symlinks so kconfig never sees the cycle
find "$TREE/feeds" -maxdepth 3 -type d \( -name "*homeproxy*" -o -name "sing-box" \) -exec rm -rf {} + 2>/dev/null || true
find "$TREE/package/feeds" -maxdepth 2 \( -name "*homeproxy*" -o -name "sing-box*" \) -exec rm -rf {} + 2>/dev/null || true

# 3. packer into repo host/ (Node >= 20.15)
cp "$HERE/host/ze-pack.mjs" "$REPO/host/"

# 4. seed config + header template (template stays LOCAL, never commit:
#    it is extracted from your own unit's stock firmware)
cp "$HERE/seed/ze.config" "$REPO/seed/"
mkdir -p "$REPO/seed/local"
cp "$HERE/seed/ze-header-template.bin" "$REPO/seed/local/" 2>/dev/null || \
  echo "NOTE: put your own 480-byte stock kernel0 header at seed/local/ze-header-template.bin"

# 5. workflow
mkdir -p "$REPO/.github/workflows"
cp "$HERE/.github/workflows/ze-firmware.yml" "$REPO/.github/workflows/"

echo "Ze adaptation applied."
echo "Build:  cp seed/ze.config $TREE/.config && bash scripts/build.sh"
echo "Pack:   node host/ze-pack.mjs pack <uImage> <squashfs> seed/local/ze-header-template.bin kernel1.bin rootfs1.bin"
echo "Selftest: node host/ze-pack.mjs selftest <stock kernel0 dump> <stock rootfs0 dump>"
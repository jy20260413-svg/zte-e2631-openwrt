#!/usr/bin/env node
/**
 * ze-pack.mjs — CMCC RAX3000Ze (ZX279128R) firmware packer
 *
 * Container format (reverse-engineered 2026-12-20 from stock mtd3/mtd5 dumps,
 * verified byte-exact against the stock header — see self-test mode):
 *
 *   kernel partition (5 MiB "kernel0"/"kernel1"):
 *     +0x000  480-byte CMCC header (template taken from stock kernel0)
 *     +0x1e0  legacy uImage (64-byte header + payload), load/entry 0x40008000
 *     ...     0xFF padding to 64-byte aligned container extent
 *   rootfs partition (32 MiB "rootfs0"/"rootfs1"):
 *     +0x000  squashfs image
 *     ...     0x00 padding to 128 KiB erase-block boundary
 *     ...     0xFF beyond (erased NAND)
 *
 *   CMCC header fields patched by this packer (all LE u32):
 *     +0x54  total = rootfsAligned + kernelAligned
 *     +0x58  uImage extent (64 + payload size)
 *     +0x5c  header size (0x1e0, kept from template)
 *     +0x60  CRC32(uImage extent bytes)          [node:zlib.crc32]
 *     +0x64  rootfs size aligned to 0x20000
 *     +0x68  kernel container extent aligned to 0x40 (480 + uImage extent)
 *     +0x6c  CRC32(rootfs + zero padding up to +0x64 extent)
 *   All other header bytes (magic 99999999 44444444 55555555 aaaaaaaa,
 *   chip code "12871", "CMCRV5.1.0", geometry tables, "ZXIC 128R UNI ...")
 *   are preserved verbatim from the stock template.
 *
 * Usage:
 *   node ze-pack.mjs pack <uImage> <squashfs> <template480> <outKernel> <outRootfs>
 *   node ze-pack.mjs selftest <stockKernel0> <stockRootfs0>
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { crc32 } from 'node:zlib';

const HDR = 0x1e0, UHDR = 64, ERASE = 0x20000, KALIGN = 0x40;
const align = (n, a) => Math.ceil(n / a) * a;
const u32 = (b, o) => b.readUInt32LE(o);
const put = (b, o, v) => b.writeUInt32LE(v >>> 0, o);

function parseUImage(buf) {
  if (buf.readUInt32BE(0) !== 0x27051956) throw new Error('not a legacy uImage');
  const size = buf.readUInt32BE(12);
  const load = buf.readUInt32BE(16), entry = buf.readUInt32BE(20);
  if (load !== 0x40008000 || entry !== 0x40008000)
    console.warn(`WARN: load/entry ${load.toString(16)}/${entry.toString(16)} != 0x40008000 (stock value)`);
  return { extent: UHDR + size, size, load, entry };
}

function squashfsUsed(buf) {
  if (buf.readUInt32LE(0) !== 0x73717368) throw new Error('not squashfs (hsqs)');
  return Number(buf.readBigUInt64LE(40));
}

function pack(uimage, rootfs, template) {
  if (template.length !== HDR) throw new Error('template must be exactly 480 bytes');
  const ui = parseUImage(uimage);
  const used = squashfsUsed(rootfs);
  const rAligned = align(used, ERASE);
  const kAligned = align(HDR + ui.extent, KALIGN);

  const hdr = Buffer.from(template);
  put(hdr, 0x58, ui.extent);
  put(hdr, 0x60, crc32(uimage.subarray(0, ui.extent)));
  put(hdr, 0x64, rAligned);
  put(hdr, 0x68, kAligned);
  put(hdr, 0x54, rAligned + kAligned);
  const rPadded = Buffer.alloc(rAligned, 0x00);
  rootfs.copy(rPadded, 0, 0, used);
  put(hdr, 0x6c, crc32(rPadded));

  const kernel = Buffer.alloc(kAligned, 0xff);
  hdr.copy(kernel, 0);
  uimage.copy(kernel, HDR, 0, ui.extent);
  return { kernel, rootfs: rPadded, hdr, ui, used, rAligned, kAligned };
}

function selftest(kPath, rPath) {
  const k = readFileSync(kPath), r = readFileSync(rPath);
  const extent = u32(k, 0x58);
  const uimage = k.subarray(HDR, HDR + extent);
  const used = squashfsUsed(r);
  const rootfs = r.subarray(0, used);
  const template = k.subarray(0, HDR);
  const out = pack(uimage, rootfs, template);

  const checks = [
    ['header byte-exact', out.hdr.equals(template)],
    ['kernel container byte-exact', out.kernel.equals(k.subarray(0, out.kAligned))],
    ['rootfs padded byte-exact', out.rootfs.equals(r.subarray(0, out.rAligned))],
    ['field +0x54 total', u32(out.hdr, 0x54) === u32(k, 0x54)],
    ['field +0x58 uImage extent', u32(out.hdr, 0x58) === u32(k, 0x58)],
    ['field +0x60 uImage CRC', u32(out.hdr, 0x60) === u32(k, 0x60)],
    ['field +0x64 rootfs aligned', u32(out.hdr, 0x64) === u32(k, 0x64)],
    ['field +0x68 kernel aligned', u32(out.hdr, 0x68) === u32(k, 0x68)],
    ['field +0x6c rootfs CRC', u32(out.hdr, 0x6c) === u32(k, 0x6c)],
  ];
  let ok = true;
  for (const [name, pass] of checks) {
    console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}`);
    if (!pass) ok = false;
  }
  console.log(`\nstock: uImage=${extent}B squashfs=${used}B rAligned=${out.rAligned} kAligned=${out.kAligned}`);
  console.log(ok ? '\nSELF-TEST OK: packer reproduces the stock container byte-for-byte.'
                 : '\nSELF-TEST FAILED — do not use for flashing.');
  process.exit(ok ? 0 : 1);
}

const [mode, ...a] = process.argv.slice(2);
if (mode === 'selftest') {
  selftest(a[0], a[1]);
} else if (mode === 'pack') {
  const [uPath, rPath, tPath, okPath, orPath] = a;
  const out = pack(readFileSync(uPath), readFileSync(rPath), readFileSync(tPath));
  writeFileSync(okPath, out.kernel);
  writeFileSync(orPath, out.rootfs);
  console.log(`packed: kernel ${out.kernel.length}B (uImage ${out.ui.extent}B), rootfs ${out.rootfs.length}B (squashfs ${out.used}B)`);
  console.log(`header: total=${u32(out.hdr,0x54)} ucrc=${u32(out.hdr,0x60).toString(16)} rcrc=${u32(out.hdr,0x6c).toString(16)}`);
} else {
  console.error('usage: ze-pack.mjs pack <uImage> <squashfs> <template480> <outKernel> <outRootfs> | selftest <stockKernel0> <stockRootfs0>');
  process.exit(2);
}
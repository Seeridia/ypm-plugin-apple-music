// Minimal, real Mach-O symbol inspection for FFmpeg's ff_extern prefix probe.
// Windows MinGW nm cannot read arm64 Mach-O; no runtime dependency is added.
// Layout: mach-o/loader.h (mach_header_64, LC_SYMTAB) and mach-o/nlist.h.
import { readFile } from "node:fs/promises";

const args = process.argv.slice(2);
const files = args.filter(arg => !arg.startsWith("-"));
for (const file of files) {
  const data = await readFile(file);
  if (data.length < 32 || data.readUInt32LE(0) !== 0xfeedfacf) throw new Error("Expected 64-bit little-endian Mach-O object");
  let table;
  for (let at = 32, n = data.readUInt32LE(16); n > 0; n--) {
    if (at + 8 > data.length) throw new Error("Invalid Mach-O load command");
    const command = data.readUInt32LE(at), size = data.readUInt32LE(at + 4);
    if (size < 8 || at + size > data.length) throw new Error("Invalid Mach-O load command size");
    if (command === 2 && size >= 24) table = {
      symbols: data.readUInt32LE(at + 8), count: data.readUInt32LE(at + 12),
      strings: data.readUInt32LE(at + 16), bytes: data.readUInt32LE(at + 20),
    };
    at += size;
  }
  if (!table || table.symbols + table.count * 16 > data.length || table.strings + table.bytes > data.length) throw new Error("Invalid Mach-O symbol table");
  for (let i = 0; i < table.count; i++) {
    const at = table.symbols + i * 16, index = data.readUInt32LE(at), type = data[at + 4];
    if (!index || index >= table.bytes || (type & 0xe0) || (args.includes("-g") && !(type & 1))) continue;
    const start = table.strings + index, end = data.indexOf(0, start);
    if (end < start || end >= table.strings + table.bytes) throw new Error("Invalid Mach-O symbol name");
    let kind = (type & 0x0e) === 0 ? "U" : (type & 0x0e) === 2 ? "A" : data[at + 5] === 1 ? "T" : "D";
    if (!(type & 1)) kind = kind.toLowerCase();
    const name = data.toString("utf8", start, end), value = data.readBigUInt64LE(at + 8).toString(16);
    console.log(args.includes("-P") ? `${name} ${kind} ${value}` : `${value.padStart(16, "0")} ${kind} ${name}`);
  }
}

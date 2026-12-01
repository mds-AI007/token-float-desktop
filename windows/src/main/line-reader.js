'use strict';
// Incremental JSONL reading: split chunks into complete lines while guarding
// against oversized lines, mirroring Rollout.consume / ClaudeTranscript.consume.

const fs = require('fs');
const path = require('path');

class LineFeeder {
  constructor(maxLineSize) {
    this.maxLineSize = maxLineSize;
    this.pending = null;        // accumulated bytes of an unfinished line
    this.skippingLine = false;  // a line exceeded the limit and is being dropped
  }

  reset() {
    this.pending = null;
    this.skippingLine = false;
  }

  // Feed one chunk; calls onLine(Buffer) for every complete line.
  feed(chunk, onLine) {
    let start = 0;
    while (start < chunk.length) {
      const newline = chunk.indexOf(10, start);
      const end = newline === -1 ? chunk.length : newline;
      const lineLength = end - start;
      if (!this.skippingLine) {
        if (this.pending === null && newline !== -1 && lineLength <= this.maxLineSize) {
          onLine(chunk.subarray(start, end));
        } else if ((this.pending === null ? 0 : this.pending.length) + lineLength <= this.maxLineSize) {
          const piece = chunk.subarray(start, end);
          this.pending = this.pending === null ? Buffer.from(piece) : Buffer.concat([this.pending, piece]);
          if (newline !== -1) onLine(this.pending);
        } else {
          this.pending = null;
          this.skippingLine = true;
        }
      }
      if (newline === -1) break;
      // Keep small buffers for the next line instead of growing unbounded.
      this.pending = null;
      this.skippingLine = false;
      start = newline + 1;
    }
  }
}

// stat with identity for rotation detection. Windows has no inode, but the
// NTFS file index exposed as stat.ino changes when a file is recreated.
function fileStatus(path) {
  try {
    const status = fs.statSync(path, { throwIfNoEntry: false });
    if (!status || !status.isFile()) return null;
    return { modified: status.mtimeMs, size: status.size, identity: String(status.ino ?? 0) };
  } catch {
    return null;
  }
}

// Read [offset, size) in chunks and feed them through the feeder.
// Returns the offset actually reached (== size on success, == offset on failure).
function readRange(path, offset, size, feeder, onLine, chunkSize = 512 * 1024) {
  let handle;
  const start = offset;
  try {
    handle = fs.openSync(path, 'r');
    let position = offset;
    const buffer = Buffer.alloc(Math.min(chunkSize, Math.max(1, size - offset)));
    while (position < size) {
      const want = Math.min(buffer.length, size - position);
      let read;
      try {
        read = fs.readSync(handle, buffer, 0, want, position);
      } catch {
        return position; // the writer may rotate or truncate the file mid-read
      }
      if (read <= 0) return position;
      feeder.feed(buffer.subarray(0, read), onLine);
      position += read;
    }
    return position;
  } catch {
    return start;
  } finally {
    if (handle !== undefined) { try { fs.closeSync(handle); } catch { /* already closed */ } }
  }
}

// Walk a directory recursively for .jsonl files. Returns [{path, mtimeMs, size}].
function listJsonlFiles(root, { includeZst = false } = {}) {
  const files = [];
  const visit = (directory) => {
    let entries;
    try {
      entries = fs.readdirSync(directory, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const entryPath = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        visit(entryPath);
      } else if (entry.isFile()) {
        if (entry.name.endsWith('.jsonl') || (includeZst && entry.name.endsWith('.jsonl.zst'))) {
          files.push(entryPath);
        }
      }
    }
  };
  try {
    if (fs.statSync(root, { throwIfNoEntry: false })?.isDirectory()) visit(root);
  } catch {
    return files;
  }
  return files;
}

module.exports = { LineFeeder, fileStatus, readRange, listJsonlFiles };

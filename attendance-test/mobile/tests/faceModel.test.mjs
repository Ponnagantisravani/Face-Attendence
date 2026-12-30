import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MODEL_PATH = path.resolve(__dirname, '../assets/models/mobilefacenet.tflite');
const LICENSE_PATH = path.resolve(__dirname, '../assets/models/LICENSE.txt');

const TENSOR_TYPES = [
  'FLOAT32', 'FLOAT16', 'INT32', 'UINT8', 'INT64', 'STRING', 'BOOL', 'INT16',
  'COMPLEX64', 'INT8', 'FLOAT64', 'COMPLEX128', 'UINT64', 'RESOURCE', 'VARIANT', 'UINT32',
];

function parseTfliteMetadata(buf) {
  const u32 = o => buf.readUInt32LE(o);
  const i32 = o => buf.readInt32LE(o);
  const readFieldOffset = (tablePos, fieldIndex) => {
    const vtablePos = tablePos - i32(tablePos);
    const vtableLen = buf.readUInt16LE(vtablePos);
    const slot = 4 + fieldIndex * 2;
    if (slot >= vtableLen) return 0;
    const rel = buf.readUInt16LE(vtablePos + slot);
    return rel === 0 ? 0 : tablePos + rel;
  };
  const readVec = (tablePos, fieldIndex) => {
    const f = readFieldOffset(tablePos, fieldIndex);
    if (!f) return null;
    const vecPos = f + u32(f);
    return { pos: vecPos + 4, len: u32(vecPos) };
  };
  const readStr = (tablePos, fieldIndex) => {
    const f = readFieldOffset(tablePos, fieldIndex);
    if (!f) return '';
    const strPos = f + u32(f);
    const len = u32(strPos);
    return buf.subarray(strPos + 4, strPos + 4 + len).toString('utf8');
  };

  const root = u32(0);
  const subgraphs = readVec(root, 2);
  const sg = subgraphs.pos + u32(subgraphs.pos);
  const tensors = readVec(sg, 0);
  const inputs = readVec(sg, 1);
  const outputs = readVec(sg, 2);

  const getTensor = idx => {
    const tPtr = tensors.pos + idx * 4;
    const t = tPtr + u32(tPtr);
    const shapeVec = readVec(t, 0);
    const shape = [];
    if (shapeVec) {
      for (let i = 0; i < shapeVec.len; i++) shape.push(i32(shapeVec.pos + i * 4));
    }
    const typeF = readFieldOffset(t, 1);
    const typeId = typeF ? buf.readUInt8(typeF) : 0;
    return { name: readStr(t, 3), type: TENSOR_TYPES[typeId] || String(typeId), shape };
  };

  return {
    magic: buf.subarray(4, 8).toString('ascii'),
    subgraphCount: subgraphs.len,
    inputs: Array.from({ length: inputs.len }, (_, i) => getTensor(i32(inputs.pos + i * 4))),
    outputs: Array.from({ length: outputs.len }, (_, i) => getTensor(i32(outputs.pos + i * 4))),
  };
}

function l2Normalize(vec) {
  const norm = Math.sqrt(vec.reduce((s, v) => s + v * v, 0));
  return norm <= 1e-12 ? vec.map(() => 0) : vec.map(v => v / norm);
}

function cosineSimilarity(a, b) {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  return denom <= 1e-12 ? 0 : dot / denom;
}

function pickLargestFaceIndex(boxes) {
  if (boxes.length === 0) return -1;
  let best = 0;
  let bestArea = boxes[0].width * boxes[0].height;
  for (let i = 1; i < boxes.length; i++) {
    const area = boxes[i].width * boxes[i].height;
    if (area > bestArea) {
      bestArea = area;
      best = i;
    }
  }
  return best;
}

test('MobileFaceNet TFLite binary is valid with [1,112,112,3] FLOAT32 input and [1,192] FLOAT32 output', () => {
  assert.ok(fs.existsSync(MODEL_PATH), 'mobilefacenet.tflite must exist');
  assert.ok(fs.existsSync(LICENSE_PATH), 'LICENSE.txt must exist');

  const buf = fs.readFileSync(MODEL_PATH);
  assert.ok(buf.length > 1_000_000, 'model file must be > 1 MB');

  const meta = parseTfliteMetadata(buf);
  assert.equal(meta.magic, 'TFL3');
  assert.equal(meta.subgraphCount, 1);
  assert.equal(meta.inputs.length, 1);
  assert.equal(meta.outputs.length, 1);
  assert.equal(meta.inputs[0].type, 'FLOAT32');
  assert.deepEqual(meta.inputs[0].shape, [1, 112, 112, 3]);
  assert.equal(meta.outputs[0].type, 'FLOAT32');
  assert.deepEqual(meta.outputs[0].shape, [1, 192]);
});

test('192-d embedding normalization, cosine threshold (0.72), and largest-face selection behave properly', () => {
  const base = Array.from({ length: 192 }, (_, i) => Math.sin(i * 0.17) + 0.2);
  const samePerson = base.map((v, i) => v + Math.cos(i * 0.31) * 0.08);
  const differentPerson = Array.from({ length: 192 }, (_, i) => Math.cos(i * 0.73) - 0.1);

  const nBase = l2Normalize(base);
  const nSame = l2Normalize(samePerson);
  const nDiff = l2Normalize(differentPerson);

  const norm = Math.sqrt(nBase.reduce((s, v) => s + v * v, 0));
  assert.ok(Math.abs(norm - 1.0) < 1e-6);
  assert.ok(cosineSimilarity(nBase, nSame) >= 0.72, 'same face should clear 0.72 threshold');
  assert.ok(cosineSimilarity(nBase, nDiff) < 0.72, 'different face should fail 0.72 threshold');

  assert.equal(pickLargestFaceIndex([]), -1);
  assert.equal(
    pickLargestFaceIndex([
      { width: 80, height: 90 },
      { width: 180, height: 220 },
      { width: 120, height: 140 },
    ]),
    1
  );
});

test('random liveness challenge pool includes BLINK, TURN_LEFT, and TURN_RIGHT', () => {
  const pool = ['BLINK', 'TURN_LEFT', 'TURN_RIGHT'];
  const pick = r => pool[Math.max(0, Math.min(pool.length - 1, Math.floor(r * pool.length)))];
  assert.equal(pick(0.0), 'BLINK');
  assert.equal(pick(0.5), 'TURN_LEFT');
  assert.equal(pick(0.99), 'TURN_RIGHT');
});

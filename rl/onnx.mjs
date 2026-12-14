// rl/onnx.mjs: writes the policy network as an ONNX model (Gemm and Relu nodes, opset 13), for onnxruntime-web/node.
// node rl/onnx.mjs rl/ckpt/policy.json rl/policy.onnx
import { readFileSync, writeFileSync } from 'node:fs';
const net = JSON.parse(readFileSync(process.argv[2] || new URL('./ckpt/policy.json', import.meta.url)));
const out = process.argv[3] || new URL('./policy.onnx', import.meta.url).pathname;
// minimal protobuf writer
const varint = n => { const b = []; n = BigInt(n); do { let x = Number(n & 0x7fn); n >>= 7n; if (n) x |= 0x80; b.push(x); } while (n); return b; };
const key = (f, w) => varint((f << 3) | w);
const bytes = (f, arr) => [...key(f, 2), ...varint(arr.length), ...arr];
const str = (f, s) => bytes(f, [...Buffer.from(s, 'utf8')]);
const int = (f, n) => [...key(f, 0), ...varint(n)];
const msg = (f, parts) => bytes(f, parts.flat(Infinity));
const floats = arr => { const b = Buffer.alloc(arr.length * 4); arr.forEach((x, i) => b.writeFloatLE(x, i * 4)); return [...b]; };
const tensor = (f, name, dims, data) => msg(f, [dims.map(d => int(1, d)), int(2, 1), str(8, name), bytes(9, floats(data))]); // dims, FLOAT, name, raw_data
const dimVal = d => typeof d === 'string' ? msg(1, [str(2, d)]) : msg(1, [int(1, d)]);
const valueInfo = (f, name, dims) => msg(f, [str(1, name), msg(2, [msg(1, [int(1, 1), msg(2, dims.map(dimVal))])])]);
const node = (inputs, outputs, op, name, attrs = []) => msg(1, [inputs.map(i => str(1, i)), outputs.map(o => str(2, o)), str(3, name), str(4, op), attrs]);
const nodes = [], inits = []; let cur = 'obs';
for (let l = 0; l < net.W.length; l++) {
  const n = net.sizes[l], m = net.sizes[l + 1], last = l === net.W.length - 1, o = last ? 'logits' : `h${l}`;
  inits.push(tensor(5, `W${l}`, [n, m], net.W[l]), tensor(5, `b${l}`, [m], net.b[l]));
  nodes.push(node([cur, `W${l}`, `b${l}`], [last ? o : o + '_pre'], 'Gemm', `gemm${l}`));
  if (!last) nodes.push(node([o + '_pre'], [o], 'Relu', `relu${l}`));
  cur = o;
}
const graph = msg(7, [nodes, str(2, 'car_soccer_policy'), inits, valueInfo(11, 'obs', ['batch', net.sizes[0]]), valueInfo(12, 'logits', ['batch', net.sizes.at(-1)])]);
const model = [...int(1, 8), ...str(2, 'car-soccer'), ...graph, ...msg(8, [str(1, ''), int(2, 13)])];
writeFileSync(out, Buffer.from(model)); console.log(`wrote ${out} (${model.length} bytes): ${net.sizes.join(' → ')}`);

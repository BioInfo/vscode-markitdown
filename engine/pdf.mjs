// Reads PDFs with LiteParse in WebAssembly, in a thread of its own: the main thread waits for the answer while Python runs.
import fs from 'node:fs';
import { workerData } from 'node:worker_threads';

const { port, flag, ceiling } = workerData;
const answered = new Int32Array(flag);
let LiteParse, memory; // from the first PDF on

/** LiteParse takes its memory itself and asks nobody. So the largest size goes into the module, where its memory is declared. */
function withLimit(module, bytes) {
    const number = at => { let value = 0, shift = 0, byte; do { byte = module[at++]; value += (byte & 127) * 2 ** shift; shift += 7; } while (byte & 128); return [value, at]; };
    const written = value => { const out = []; do { out.push(value % 128 + (value > 127 ? 128 : 0)); value = Math.floor(value / 128); } while (value); return out; };
    for (let at = 8; at < module.length;) {
        const [size, inside] = number(at + 1);
        if (module[at] === 5) { // the memory section: one memory, without a largest size
            const [first] = number(inside + 2);
            if (module[inside] !== 1 || module[inside + 1] !== 0) { throw new Error('LiteParse declares its memory in another way than we know'); }
            const body = [1, 1, ...written(first), ...written(Math.max(first, Math.min(65536, Math.floor(bytes / 65536))))];
            return Buffer.concat([module.subarray(0, at), Buffer.from([5, ...written(body.length), ...body]), module.subarray(inside + size)]);
        }
        at = inside + size;
    }
    throw new Error('LiteParse has no memory of its own');
}

function reply(answer) {
    port.postMessage(JSON.stringify(answer));
    Atomics.store(answered, 0, 1);
    Atomics.notify(answered, 0);
}

function failed(error) {
    // After a fault in its own code LiteParse can't be used again: the next PDF gets a new thread.
    const broken = !memory || error instanceof WebAssembly.RuntimeError;
    // It takes memory in large steps and breaks when the next one is refused.
    const full = broken && memory?.buffer.byteLength > ceiling / 2;
    reply({ error: String(error?.message ?? error), full, broken });
}

// A fault in LiteParse can come up outside of the call, which then never ends. The main thread waits, so it has to hear of it.
process.on('uncaughtException', failed);

port.on('message', async ({ file, data, settings }) => {
    try {
        if (!memory) { // here, so that a fault in the start is an answer too
            const module = await import('./parts/liteparse/liteparse_wasm.mjs');
            ({ memory } = module.initSync({ module: withLimit(fs.readFileSync(new URL('./parts/liteparse/liteparse_wasm_bg.wasm', import.meta.url)), ceiling) }));
            ({ LiteParse } = module);
        }
        const reader = new LiteParse(settings);
        const result = await reader.parse(data ?? new Uint8Array(fs.readFileSync(file)));
        reader.free();
        reply({ result });
    } catch (error) {
        failed(error);
    }
});

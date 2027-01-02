// A ceiling for the memory of WebAssembly: WebAssembly asks with grow() before it takes
// more, so grow() is replaced and refuses when the memory would be larger than the limit.
export function limitMemory(bytes) {
    const grow = WebAssembly.Memory.prototype.grow;
    WebAssembly.Memory.prototype.grow = function (delta) {
        const pages = this.buffer.byteLength / 65536;
        if ((pages + delta) * 65536 > bytes) {
            throw new RangeError(`Memory would grow past the limit of ${bytes} bytes`);
        }
        return grow.call(this, delta);
    };
}

// 마이크 소리를 480샘플(10ms)씩 모아 RNNoise 로 소음을 지운다. strong-noise.js 가 불러 쓴다.
import createRNNWasmModuleSync from './rnnoise-sync.js';

const FRAME = 480, SCALE = 32768; // RNNoise 는 16비트 크기의 숫자를 받는다
let rn = null;

registerProcessor('rnnoise', class extends AudioWorkletProcessor {
  constructor() {
    super();
    rn ||= createRNNWasmModuleSync();
    this.state = rn._rnnoise_create(0);
    this.buf = rn._malloc(FRAME * 4);
    if (!this.state || !this.buf) throw new Error('RNNoise 를 준비하지 못했습니다');
    this.inn = new Float32Array(FRAME); this.n = 0;
    // 나갈 소리를 담는 고리. 10ms 를 미리 채워 두어 끊기지 않게 한다
    this.ring = new Float32Array(FRAME * 4); this.r = 0; this.w = FRAME;
    this.on = true;
    this.port.onmessage = () => this.free();
  }
  free() {
    if (!this.on) return;
    this.on = false;
    rn._rnnoise_destroy(this.state); rn._free(this.buf);
  }
  process([input], [output]) {
    if (!this.on) return false;
    const x = input[0], y = output[0], size = this.ring.length;
    for (let i = 0; i < y.length; i++) {
      this.inn[this.n++] = x ? x[i] : 0;
      if (this.n === FRAME) { this.n = 0; this.clean(); }
      y[i] = this.ring[this.r]; this.r = (this.r + 1) % size;
    }
    return true;
  }
  clean() {
    const at = this.buf >> 2, size = this.ring.length;
    let heap = rn.HEAPF32;
    for (let i = 0; i < FRAME; i++) heap[at + i] = this.inn[i] * SCALE;
    rn._rnnoise_process_frame(this.state, this.buf, this.buf);
    heap = rn.HEAPF32; // 메모리가 늘어나면 새것으로 바뀐다
    for (let i = 0; i < FRAME; i++) { this.ring[this.w] = heap[at + i] / SCALE; this.w = (this.w + 1) % size; }
  }
});

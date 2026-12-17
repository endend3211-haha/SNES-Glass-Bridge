class SnesAudioProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.capacity = 65536;
    this.mask = this.capacity - 1;
    this.prebuffer = 1920;   // ~60ms jitter cushion at 32kHz
    this.maxBuffered = 6400; // ~200ms max latency cap at 32kHz
    this.left = new Float32Array(this.capacity);
    this.right = new Float32Array(this.capacity);
    this.read = 0;
    this.write = 0;
    this.lastL = 0;
    this.lastR = 0;
    this.primed = false;

    this.port.onmessage = (event) => {
      const data = event.data;
      if (data?.type === 'reset') {
        this.read = 0;
        this.write = 0;
        this.lastL = 0;
        this.lastR = 0;
        this.primed = false;
        return;
      }
      const l = data?.left instanceof ArrayBuffer ? new Float32Array(data.left) : null;
      const r = data?.right instanceof ArrayBuffer ? new Float32Array(data.right) : null;
      if (!l || !r) return;

      const count = Math.min(l.length, r.length);
      for (let i = 0; i < count; i++) {
        this.left[this.write] = l[i];
        this.right[this.write] = r[i];
        this.write = (this.write + 1) & this.mask;
        if (this.write === this.read) {
          this.read = (this.read + 1) & this.mask;
        }
      }

      const queued = (this.write - this.read) & this.mask;
      if (queued > this.maxBuffered) {
        this.read = (this.write - this.maxBuffered) & this.mask;
      }
      if (!this.primed && queued >= this.prebuffer) {
        this.primed = true;
      }
    };
  }

  process(_inputs, outputs) {
    const output = outputs[0];
    if (!output || output.length === 0) return true;
    const l = output[0];
    const r = output[1] || output[0];

    if (!this.primed) {
      for (let i = 0; i < l.length; i++) {
        this.lastL *= 0.9;
        this.lastR *= 0.9;
        l[i] = this.lastL;
        r[i] = this.lastR;
      }
      return true;
    }

    for (let i = 0; i < l.length; i++) {
      if (this.read !== this.write) {
        const sl = this.left[this.read];
        const sr = this.right[this.read];
        this.read = (this.read + 1) & this.mask;
        this.lastL = sl;
        this.lastR = sr;
        l[i] = sl;
        r[i] = sr;
      } else {
        // Underrun: re-arm jitter prebuffer and fade out smoothly to avoid clicks
        this.primed = false;
        this.lastL *= 0.92;
        this.lastR *= 0.92;
        l[i] = this.lastL;
        r[i] = this.lastR;
      }
    }
    return true;
  }
}

registerProcessor('snes-audio', SnesAudioProcessor);

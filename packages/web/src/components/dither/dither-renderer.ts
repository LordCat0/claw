import { fragmentShader, maxColors, vertexShader } from './dither-shader';

export interface DitherOptions {
  colors: string[];
  dotSize: number;
  intensity: number;
  speed: number;
}

const frameInterval = 1000 / 30;

// skips the sleepy first few seconds of the animation
const startTime = 10;

export class DitherRenderer {
  private readonly canvas: HTMLCanvasElement;
  private readonly options: DitherOptions;
  private readonly gl: WebGL2RenderingContext | null;
  private readonly resizeObserver: ResizeObserver;
  private readonly reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  private readonly darkMode = window.matchMedia('(prefers-color-scheme: dark)');
  private program: WebGLProgram | null = null;
  private frame = 0;
  private lastFrame = 0;
  private time = startTime;

  constructor(canvas: HTMLCanvasElement, options: DitherOptions) {
    this.canvas = canvas;
    this.options = options;
    this.gl = canvas.getContext('webgl2', {
      antialias: false,
      depth: false,
      powerPreference: 'low-power'
    });
    this.resizeObserver = new ResizeObserver(this.resize);
  }

  start() {
    if (!this.gl) {
      return;
    }

    this.canvas.addEventListener('webglcontextlost', this.onContextLost);
    this.canvas.addEventListener('webglcontextrestored', this.setup);
    this.reducedMotion.addEventListener('change', this.play);
    this.darkMode.addEventListener('change', this.updateColors);
    this.setup();

    const canMeasurePixels = 'devicePixelContentBoxSize' in ResizeObserverEntry.prototype;
    this.resizeObserver.observe(this.canvas, {
      box: canMeasurePixels ? 'device-pixel-content-box' : 'content-box'
    });
  }

  stop() {
    cancelAnimationFrame(this.frame);
    this.resizeObserver.disconnect();
    this.canvas.removeEventListener('webglcontextlost', this.onContextLost);
    this.canvas.removeEventListener('webglcontextrestored', this.setup);
    this.reducedMotion.removeEventListener('change', this.play);
    this.darkMode.removeEventListener('change', this.updateColors);
    this.gl?.deleteProgram(this.program);
    this.program = null;
  }

  private setup = () => {
    this.program = this.createProgram();
    if (!this.gl || !this.program) {
      return;
    }

    this.gl.useProgram(this.program);
    this.gl.uniform1f(this.uniform('uIntensity'), this.options.intensity);
    this.updateColors();
    this.updateSize();
    this.play();
  };

  private createProgram() {
    const gl = this.gl;
    const program = gl?.createProgram();
    if (!gl || !program) {
      return null;
    }

    const sources = [
      { type: gl.VERTEX_SHADER, source: vertexShader },
      { type: gl.FRAGMENT_SHADER, source: fragmentShader }
    ];

    for (const { type, source } of sources) {
      const shader = gl.createShader(type);
      if (!shader) {
        gl.deleteProgram(program);
        return null;
      }

      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
      gl.deleteShader(shader);
    }

    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      console.error('Dither failed to start', gl.getProgramInfoLog(program));
      gl.deleteProgram(program);
      return null;
    }

    return program;
  }

  private uniform(name: string) {
    return this.program && this.gl
      ? this.gl.getUniformLocation(this.program, name)
      : null;
  }

  private updateColors = () => {
    const colors = this.options.colors.slice(0, maxColors);

    // the browser untangles css variables for us, how kind
    const channels = colors.flatMap(color => {
      this.canvas.style.color = color;
      const rgb = getComputedStyle(this.canvas).color.match(/[\d.]+/g) ?? [];
      return rgb.slice(0, 3).map(channel => Number(channel) / 255);
    });

    this.gl?.uniform3fv(this.uniform('uColors'), channels);
    this.gl?.uniform1i(this.uniform('uColorCount'), colors.length);
    this.draw();
  };

  private resize = ([entry]: ResizeObserverEntry[]) => {
    const pixels = entry.devicePixelContentBoxSize?.[0];
    const width = pixels?.inlineSize ?? entry.contentRect.width * window.devicePixelRatio;
    const height = pixels?.blockSize ?? entry.contentRect.height * window.devicePixelRatio;

    this.canvas.width = Math.max(1, Math.round(width));
    this.canvas.height = Math.max(1, Math.round(height));
    this.updateSize();
  };

  private updateSize() {
    const pixelRatio = window.devicePixelRatio;

    const dotPixels = Math.max(1, Math.round(this.options.dotSize * pixelRatio));

    this.gl?.viewport(0, 0, this.canvas.width, this.canvas.height);
    this.gl?.uniform1f(this.uniform('uDotPixels'), dotPixels);
    this.gl?.uniform1f(this.uniform('uPixelRatio'), pixelRatio);
    this.gl?.uniform1f(this.uniform('uHeight'), this.canvas.height / pixelRatio);
    this.draw();
  }

  private play = () => {
    cancelAnimationFrame(this.frame);
    if (!this.reducedMotion.matches) {
      this.lastFrame = performance.now();
      this.frame = requestAnimationFrame(this.tick);
    }
  };

  private tick = (now: number) => {
    this.frame = requestAnimationFrame(this.tick);
    const elapsed = now - this.lastFrame;

    // a little wiggle room keeps 60hz screens at a steady 30fps
    if (elapsed < frameInterval - 2) {
      return;
    }

    // no time travel after coming back from another tab
    this.time += Math.min(elapsed, 100) / 1000 * this.options.speed;
    this.lastFrame = now;
    this.draw();
  };

  private draw() {
    if (!this.gl || !this.program) {
      return;
    }

    this.gl.uniform1f(this.uniform('uTime'), this.time);
    this.gl.drawArrays(this.gl.TRIANGLES, 0, 3);
  }

  private onContextLost = (event: Event) => {
    event.preventDefault();
    cancelAnimationFrame(this.frame);
    this.program = null;
  };
}

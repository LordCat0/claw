import { useEffect, useRef } from 'preact/hooks';
import { DitherRenderer } from './dither-renderer';
import * as styles from './dither.css';

interface DitherProps {
  colors: string[];
  dotSize?: number;
  intensity?: number;
  speed?: number;
}

export default function Dither(props: DitherProps) {
  const { colors, dotSize = 1, intensity = 0.85, speed = 1 } = props;
  const canvas = useRef<HTMLCanvasElement>(null);
  const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  useEffect(() => {
    if (!canvas.current) {
      return;
    }

    const renderer = new DitherRenderer(canvas.current, {
      colors,
      dotSize,
      intensity,
      speed
    });
    renderer.start();

    return () => renderer.stop();
  }, [colors.join('|'), dotSize, intensity, speed]);

  if (prefersReducedMotion) {
    // Don't show the dither animation if the user probably doesnt want it idk
    return null;
  }

  return (
    <canvas
      ref={canvas}
      className={styles.canvas}
      aria-hidden="true"
    />
  );
}

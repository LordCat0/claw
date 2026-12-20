import * as styles from './splitter.css';

interface SplitterProps {
  width: number;
  onResize: (width: number) => void;
}

const MIN_WIDTH = 280;
const KEYBOARD_STEP = 24;

/**
 * keeps the stage panel from squeezing the editor (or itself) into nothing.
 * @param width - how wide the stage panel wants to be.
 * @returns the width it gets to be.
 */
function clamp (width: number) {
  return Math.round(Math.min(Math.max(width, MIN_WIDTH), window.innerWidth - MIN_WIDTH));
}

export default function Splitter (props: SplitterProps) {
  const onPointerDown = (event: PointerEvent) => {
    const handle = event.currentTarget as HTMLElement;
    const startX = event.clientX;
    const startWidth = props.width;
    handle.setPointerCapture(event.pointerId);

    const move = (moveEvent: PointerEvent) => {
      props.onResize(clamp(startWidth + startX - moveEvent.clientX));
    };
    const end = () => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', end);
      handle.removeEventListener('pointercancel', end);
    };

    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', end);
    handle.addEventListener('pointercancel', end);
    event.preventDefault();
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'ArrowLeft') {
      props.onResize(clamp(props.width + KEYBOARD_STEP));
    } else if (event.key === 'ArrowRight') {
      props.onResize(clamp(props.width - KEYBOARD_STEP));
    }
  };

  return (
    <div
      className={styles.splitter}
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize stage panel"
      aria-valuenow={props.width}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onKeyDown={onKeyDown}
    />
  );
}

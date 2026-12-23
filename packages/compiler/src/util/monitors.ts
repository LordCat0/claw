import type { Monitor, Sprite } from '../types.ts';

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

const STAGE_WIDTH = 480;
const STAGE_HEIGHT = 360;
const GAP = 5;
// monitors without a size of their own get this one, and the console is always there
const CONSOLE: Box = {
  x: GAP,
  y: GAP,
  width: 100,
  height: 200
};

/**
 * makes the monitors that show and hide blocks need, since scratch only toggles existing ones.
 * @param targets - finished sprites, including the stage.
 * @param stage - owner of every variable that isn't in the sprite using it.
 * @param shown - source names of everything that gets shown, keyed by id.
 * @returns one invisible monitor per variable or list that gets shown or hidden.
 */
export function hiddenMonitors (
  targets: Sprite[],
  stage: Sprite,
  shown: Record<string, string>
) {
  const found: Record<string, Monitor> = Object.create(null);

  for (const target of targets) {
    for (const { opcode, fields } of Object.values(target.blocks)) {
      const kind = /^data_(?:show|hide)(variable|list)$/.exec(opcode)?.[1];

      if (!kind) {
        continue;
      }

      const list = kind === 'list';
      const storage = list ? 'lists' : 'variables';
      const id = String(fields[kind.toUpperCase()][1]);
      const owner = Object.hasOwn(target[storage], id) ? target : stage;
      const [name, value] = owner[storage][id];
      found[id] ??= {
        id,
        mode: list ? 'list' : 'default',
        opcode: list ? 'data_listcontents' : 'data_variable',
        params: {
          // scratch puts the real name back for lists, but variables can always look right
          [kind.toUpperCase()]: list ? name : shown[id] ?? name
        },
        spriteName: owner.isStage ? null : owner.name,
        // players read this before the first update, so lists can't leave it out
        value,
        visible: false,
        width: 0,
        height: 0,
        x: 0,
        y: 0,
        ...(!list && {
          sliderMin: 0,
          sliderMax: 100,
          isDiscrete: true
        })
      };
    }
  }

  const monitors = Object.values(found);
  arrange(monitors);

  return monitors;
}

/**
 * spreads monitors over the stage, starting a new layer when it is full.
 * @param monitors - monitors to move.
 * @returns {void}
 */
function arrange (monitors: Monitor[]) {
  const lists = monitors.filter(({ mode }) => mode === 'list');
  const variables = monitors.filter(({ mode }) => mode !== 'list');
  let taken = [CONSOLE];

  // lists are the bulky ones, so they get to pick first
  for (const monitor of [...lists, ...variables]) {
    const sizes = monitor.mode === 'list'
      ? [[100, 200], [100, 145]]
      : [[labelWidth(monitor), 25]];
    let box = place(sizes, taken);

    if (!box) {
      taken = [CONSOLE];
      box = place(sizes, taken);
    }

    taken.push(box);
    monitor.x = box.x;
    monitor.y = box.y;

    if (monitor.mode === 'list') {
      monitor.width = box.width;
      monitor.height = box.height;
    }
  }
}

// a guess, the real width depends on the font and the value
function labelWidth ({ params, spriteName }: Monitor) {
  const label = spriteName ? `${spriteName}: ${params.VARIABLE}` : params.VARIABLE;

  return Math.min(label.length * 7 + 70, STAGE_WIDTH - GAP * 2);
}

// finds the first free spot, going down and then to the right
function place (sizes: number[][], taken: Box[]): Box | undefined {
  for (const [width, height] of sizes) {
    for (let x = GAP; x + width <= STAGE_WIDTH - GAP; x += GAP) {
      for (let y = GAP; y + height <= STAGE_HEIGHT - GAP; y += GAP) {
        const free = taken.every(box =>
          x >= box.x + box.width + GAP ||
          box.x >= x + width + GAP ||
          y >= box.y + box.height + GAP ||
          box.y >= y + height + GAP
        );

        if (free) {
          return {
            x,
            y,
            width,
            height
          };
        }
      }
    }
  }
}

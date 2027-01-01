import { builtIn } from '../emit/sharing.ts';
import type { Sprite } from '../types.ts';

// scratch ignores cloud variables without this in front of their name
const CLOUD_PREFIX = '☁ ';

/**
 * gives every variable and list that a block could show the name it has in the source.
 * the editor mixes up names that a sprite sees twice, so only one of them can be plain.
 * @param targets - finished sprites, including the stage.
 * @param stage - sprite whose variables everyone can see.
 * @param consoleList - id of the list that print uses.
 * @returns source names of everything that gets shown, keyed by id.
 */
export function nameShown (targets: Sprite[], stage: Sprite, consoleList: string) {
  const blocks = targets.flatMap(target => Object.values(target.blocks));
  const shown: Record<string, string> = Object.create(null);

  for (const { opcode, fields } of blocks) {
    if (/^data_show(variable|list)$/.test(opcode)) {
      const [label, id] = fields.VARIABLE ?? fields.LIST;
      const [name] = String(label).split('@');

      // a list nobody named has nothing better to go by
      if (!name.startsWith('$')) {
        shown[String(id)] ??= name;
      }
    }
  }

  for (const [id, entry] of Object.entries(stage.variables)) {
    const [label, , cloud] = entry;

    if (cloud) {
      entry[0] = CLOUD_PREFIX + label.split('@')[0];

      if (shown[id]) {
        shown[id] = entry[0];
      }
    }
  }

  // without an id, propertyOf goes by name, so nothing else can take that name
  const asked = blocks
    .filter(({ opcode, fields, inputs }) =>
      opcode === 'sensing_of' &&
      !fields.PROPERTY[1] &&
      !(inputs.OBJECT[0] === 1 && builtIn.includes(String(fields.PROPERTY[0])))
    )
    .map(({ fields }) => String(fields.PROPERTY[0]));
  const labels: Record<string, string> = Object.create(null);

  for (const sprite of [...targets.filter(target => target !== stage), stage]) {
    const visible = sprite === stage ? targets : [sprite, stage];

    for (const storage of ['variables', 'lists'] as const) {
      for (const [id, entry] of Object.entries(sprite[storage])) {
        const name = shown[id];

        if (!name || (storage === 'variables' && asked.includes(name))) {
          continue;
        }

        const others = visible
          .flatMap(target => Object.entries<[string, ...unknown[]]>(target[storage]))
          .filter(([other, [label]]) => other !== id && label === name);
        const taken = others.some(([other]) => labels[other] || other === consoleList);

        for (const [other, item] of taken ? [] : others) {
          item[0] = labels[other] = `${name}@${other}`;
        }

        entry[0] = labels[id] = taken ? `${name}@${id}` : name;
      }
    }
  }

  for (const { variables, lists } of targets) {
    for (const [id, [label]] of Object.entries({ ...variables, ...lists })) {
      labels[id] = label;
    }
  }

  for (const { fields, inputs } of blocks) {
    for (const field of Object.values(fields)) {
      field[0] = labels[String(field[1])] ?? field[0];
    }

    // scratch only wants a name here, the id was just for finding it
    if (fields.PROPERTY) {
      fields.PROPERTY[1] = null;
    }

    for (const value of Object.values(inputs).flat()) {
      if (Array.isArray(value)) {
        value[1] = labels[String(value[2])] ?? value[1];
      }
    }
  }

  return shown;
}

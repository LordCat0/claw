import type { SidebarsConfig } from "@docusaurus/plugin-content-docs";

const sidebars: SidebarsConfig = {
  sidebars: [
    'intro',
    {
      type: 'category',
      label: 'Getting started',
      collapsed: false,
      items: [
        'getting-started/installation',
        'getting-started/your-first-project',
        'getting-started/packages'
      ]
    },
    {
      type: 'category',
      label: 'Language',
      collapsed: false,
      items: [
        'language/variables',
        'language/functions',
        'language/comments',
        'language/enums',
        'language/structs',
        'language/loops',
        'language/errors',
        'language/modules',
        'language/types'
      ]
    },
  ]
};

export default sidebars;

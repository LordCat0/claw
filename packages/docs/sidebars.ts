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
        'getting-started/running-your-project',
        'getting-started/packages'
      ]
    },
    {
      type: 'category',
      label: 'Language',
      collapsed: false,
      items: [
        'language/comments',
        'language/variables',
        'language/functions',
        'language/globals',
        'language/loops',
        'language/structs',
        'language/enums',
        'language/types',
        'language/errors',
        'language/modules'
      ]
    },
  ]
};

export default sidebars;

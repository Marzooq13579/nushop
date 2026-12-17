import { catalog } from './index.ts';
console.log(
  JSON.stringify(
    {
      stats: catalog.stats,
      fields: [...catalog.fields.keys()],
      categories: [...catalog.leaves.values()],
    },
    null,
    2,
  ),
);

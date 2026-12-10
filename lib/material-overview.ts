import type { MaterialRecipe } from "./material-dispatch";

export function groupMaterialRecipes(recipes: MaterialRecipe[]) {
  const groups = new Map<string, { materialCode: string; materialRevision: string; operations: Map<string, MaterialRecipe[]> }>();
  for (const recipe of recipes) {
    if (!recipe.enabled) continue;
    const key = JSON.stringify([recipe.materialCode, recipe.materialRevision]);
    let group = groups.get(key);
    if (!group) { group = { materialCode: recipe.materialCode, materialRevision: recipe.materialRevision, operations: new Map() }; groups.set(key, group); }
    const operation = group.operations.get(recipe.operationCode) ?? [];
    operation.push(recipe); group.operations.set(recipe.operationCode, operation);
  }
  const compare = (a: string, b: string) => a.localeCompare(b, "zh-CN", { numeric: true });
  return [...groups.values()].sort((a, b) => compare(a.materialCode, b.materialCode) || compare(a.materialRevision, b.materialRevision)).map(group => ({
    materialCode: group.materialCode, materialRevision: group.materialRevision,
    operations: [...group.operations].sort(([a], [b]) => compare(a, b)).map(([operationCode, items]) => ({ operationCode, recipes: [...items].sort((a, b) => compare(a.machineId, b.machineId)) })),
  }));
}

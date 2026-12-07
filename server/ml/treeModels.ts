/**
 * Pure TypeScript Regression Tree, Random Forest, Regularized Gradient Boosted Trees (XGBoost-style),
 * and Exact TreeSHAP attribution engine (Lundberg et al., 2018 path-tracking recursion).
 */

export interface TreeNode {
  isLeaf: boolean;
  value: number;
  cover: number; // number of training samples reaching this node
  featureIndex?: number;
  threshold?: number;
  left?: TreeNode;
  right?: TreeNode;
}

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function buildCartTree(
  X: number[][],
  y: number[],
  indices: number[],
  depth: number,
  maxDepth: number,
  minSamplesLeaf: number,
  maxFeatures: number,
  regLambda: number,
  rng: () => number,
): TreeNode {
  const n = indices.length;
  let sumY = 0;
  for (const idx of indices) sumY += y[idx];
  const leafValue = sumY / (n + regLambda);

  if (depth >= maxDepth || n < minSamplesLeaf * 2) {
    return { isLeaf: true, value: leafValue, cover: n };
  }

  const numFeatures = X[0]?.length ?? 0;
  if (numFeatures === 0) {
    return { isLeaf: true, value: leafValue, cover: n };
  }

  // Feature subsampling
  const allFeat = Array.from({ length: numFeatures }, (_, i) => i);
  if (maxFeatures < numFeatures) {
    for (let i = allFeat.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [allFeat[i], allFeat[j]] = [allFeat[j], allFeat[i]];
    }
  }
  const candFeatures = allFeat.slice(0, Math.min(maxFeatures, numFeatures));

  const parentScore = (sumY * sumY) / (n + regLambda);
  let bestGain = 1e-9;
  let bestFeat = -1;
  let bestThresh = 0;
  let bestLeft: number[] = [];
  let bestRight: number[] = [];

  for (const f of candFeatures) {
    const pairs = indices.map((idx) => ({ x: X[idx][f], y: y[idx], idx }));
    pairs.sort((a, b) => a.x - b.x);

    let leftSum = 0;
    let leftCount = 0;
    for (let i = 0; i < pairs.length - 1; i++) {
      leftSum += pairs[i].y;
      leftCount++;
      const rightCount = n - leftCount;
      if (pairs[i].x === pairs[i + 1].x) continue;
      if (leftCount < minSamplesLeaf || rightCount < minSamplesLeaf) continue;

      const rightSum = sumY - leftSum;
      const gain =
        (leftSum * leftSum) / (leftCount + regLambda) +
        (rightSum * rightSum) / (rightCount + regLambda) -
        parentScore;

      if (gain > bestGain) {
        bestGain = gain;
        bestFeat = f;
        bestThresh = (pairs[i].x + pairs[i + 1].x) / 2;
        bestLeft = pairs.slice(0, leftCount).map((p) => p.idx);
        bestRight = pairs.slice(leftCount).map((p) => p.idx);
      }
    }
  }

  if (bestFeat === -1) {
    return { isLeaf: true, value: leafValue, cover: n };
  }

  return {
    isLeaf: false,
    value: leafValue,
    cover: n,
    featureIndex: bestFeat,
    threshold: bestThresh,
    left: buildCartTree(X, y, bestLeft, depth + 1, maxDepth, minSamplesLeaf, maxFeatures, regLambda, rng),
    right: buildCartTree(X, y, bestRight, depth + 1, maxDepth, minSamplesLeaf, maxFeatures, regLambda, rng),
  };
}

function predictSingleTree(node: TreeNode, x: number[]): number {
  let cur = node;
  while (!cur.isLeaf && cur.featureIndex !== undefined && cur.threshold !== undefined) {
    cur = x[cur.featureIndex] <= cur.threshold ? cur.left! : cur.right!;
  }
  return cur.value;
}

/**
 * Exact TreeSHAP algorithm (Lundberg et al., 2018) computing Shapley values for a single regression tree.
 */
interface PathElement {
  featureIndex: number;
  zeroFraction: number;
  oneFraction: number;
  pweight: number;
}

function extendPath(
  path: PathElement[],
  uniqueDepth: number,
  zeroFraction: number,
  oneFraction: number,
  featureIndex: number,
): PathElement[] {
  const next = path.map((p) => ({ ...p }));
  next[uniqueDepth] = {
    featureIndex,
    zeroFraction,
    oneFraction,
    pweight: uniqueDepth === 0 ? 1 : 0,
  };
  for (let i = uniqueDepth - 1; i >= 0; i--) {
    next[i + 1].pweight += (oneFraction * next[i].pweight * (i + 1)) / (uniqueDepth + 1);
    next[i].pweight = (zeroFraction * next[i].pweight * (uniqueDepth - i)) / (uniqueDepth + 1);
  }
  return next;
}

function unwindPath(path: PathElement[], uniqueDepth: number, pathIdx: number): PathElement[] {
  const next = path.map((p) => ({ ...p }));
  const oneFraction = next[pathIdx].oneFraction;
  const zeroFraction = next[pathIdx].zeroFraction;
  let nextOnePortion = next[uniqueDepth].pweight;

  for (let i = uniqueDepth - 1; i >= 0; i--) {
    if (oneFraction !== 0) {
      const tmp = next[i].pweight;
      next[i].pweight = (nextOnePortion * (uniqueDepth + 1)) / ((i + 1) * oneFraction);
      nextOnePortion = tmp - next[i].pweight * zeroFraction * ((uniqueDepth - i) / (uniqueDepth + 1));
    } else {
      next[i].pweight = (next[i].pweight * (uniqueDepth + 1)) / (zeroFraction * (uniqueDepth - i));
    }
  }
  for (let i = pathIdx; i < uniqueDepth; i++) {
    next[i].featureIndex = next[i + 1].featureIndex;
    next[i].zeroFraction = next[i + 1].zeroFraction;
    next[i].oneFraction = next[i + 1].oneFraction;
  }
  return next;
}

function unwoundPathSum(path: PathElement[], uniqueDepth: number, pathIdx: number): number {
  const oneFraction = path[pathIdx].oneFraction;
  const zeroFraction = path[pathIdx].zeroFraction;
  let nextOnePortion = path[uniqueDepth].pweight;
  let total = 0;

  for (let i = uniqueDepth - 1; i >= 0; i--) {
    if (oneFraction !== 0) {
      const tmp = (nextOnePortion * (uniqueDepth + 1)) / ((i + 1) * oneFraction);
      total += tmp;
      nextOnePortion = path[i].pweight - tmp * zeroFraction * ((uniqueDepth - i) / (uniqueDepth + 1));
    } else {
      total += (path[i].pweight * (uniqueDepth + 1)) / (zeroFraction * (uniqueDepth - i));
    }
  }
  return total;
}

function treeShapRecurse(
  node: TreeNode,
  x: number[],
  phi: number[],
  path: PathElement[],
  uniqueDepth: number,
  parentZeroFraction: number,
  parentOneFraction: number,
  parentFeatureIndex: number,
): void {
  const updatedPath = extendPath(path, uniqueDepth, parentZeroFraction, parentOneFraction, parentFeatureIndex);

  if (node.isLeaf || node.featureIndex === undefined || node.threshold === undefined) {
    for (let i = 1; i <= uniqueDepth; i++) {
      const w = unwoundPathSum(updatedPath, uniqueDepth, i);
      phi[updatedPath[i].featureIndex] +=
        w * (updatedPath[i].oneFraction - updatedPath[i].zeroFraction) * node.value;
    }
    return;
  }

  const feat = node.featureIndex;
  const hotChild = x[feat] <= node.threshold ? node.left! : node.right!;
  const coldChild = x[feat] <= node.threshold ? node.right! : node.left!;

  let incomingZero = 1;
  let incomingOne = 1;
  let pathIdx = -1;
  let activePath = updatedPath;
  let activeDepth = uniqueDepth;

  for (let i = 1; i <= activeDepth; i++) {
    if (activePath[i].featureIndex === feat) {
      pathIdx = i;
      break;
    }
  }
  if (pathIdx !== -1) {
    incomingZero = activePath[pathIdx].zeroFraction;
    incomingOne = activePath[pathIdx].oneFraction;
    activePath = unwindPath(activePath, activeDepth, pathIdx);
    activeDepth -= 1;
  }

  const hotFraction = hotChild.cover / Math.max(1, node.cover);
  const coldFraction = coldChild.cover / Math.max(1, node.cover);

  treeShapRecurse(hotChild, x, phi, activePath, activeDepth + 1, hotFraction * incomingZero, incomingOne, feat);
  treeShapRecurse(coldChild, x, phi, activePath, activeDepth + 1, coldFraction * incomingZero, 0, feat);
}

export function computeSingleTreeShap(tree: TreeNode, x: number[], numFeatures: number): number[] {
  const phi = new Array<number>(numFeatures).fill(0);
  treeShapRecurse(tree, x, phi, [], 0, 1, 1, -1);
  return phi;
}

export class RandomForestModel {
  trees: TreeNode[] = [];
  numFeatures = 0;
  baseValue = 0;

  fit(
    X: number[][],
    y: number[],
    opts: { nTrees?: number; maxDepth?: number; minSamplesLeaf?: number; seed?: number } = {},
  ): void {
    const nTrees = opts.nTrees ?? 24;
    const maxDepth = opts.maxDepth ?? 5;
    const minSamplesLeaf = opts.minSamplesLeaf ?? 2;
    const rng = mulberry32(opts.seed ?? 42);

    this.numFeatures = X[0]?.length ?? 0;
    this.trees = [];
    this.baseValue = y.length > 0 ? y.reduce((a, b) => a + b, 0) / y.length : 0;

    if (X.length === 0 || this.numFeatures === 0) return;

    const maxFeatures = Math.max(1, Math.round(Math.sqrt(this.numFeatures) + this.numFeatures * 0.35));
    for (let t = 0; t < nTrees; t++) {
      const bootIdx = Array.from({ length: X.length }, () => Math.floor(rng() * X.length));
      const tree = buildCartTree(X, y, bootIdx, 0, maxDepth, minSamplesLeaf, maxFeatures, 0, rng);
      this.trees.push(tree);
    }
  }

  predictRow(x: number[]): number {
    if (this.trees.length === 0) return this.baseValue;
    let total = 0;
    for (const tree of this.trees) {
      total += predictSingleTree(tree, x);
    }
    return total / this.trees.length;
  }

  predict(X: number[][]): number[] {
    return X.map((row) => this.predictRow(row));
  }

  explainRowShap(x: number[]): { baseValue: number; shapValues: number[] } {
    const shap = new Array<number>(this.numFeatures).fill(0);
    if (this.trees.length === 0) return { baseValue: this.baseValue, shapValues: shap };

    let expectedMean = 0;
    for (const tree of this.trees) {
      expectedMean += treeExpectedValue(tree);
      const phi = computeSingleTreeShap(tree, x, this.numFeatures);
      for (let i = 0; i < this.numFeatures; i++) {
        shap[i] += phi[i] / this.trees.length;
      }
    }
    return {
      baseValue: expectedMean / this.trees.length,
      shapValues: shap,
    };
  }
}

export class GradientBoostedModel {
  trees: TreeNode[] = [];
  baseScore = 0;
  learningRate = 0.12;
  numFeatures = 0;

  fit(
    X: number[][],
    y: number[],
    opts: { nEstimators?: number; learningRate?: number; maxDepth?: number; regLambda?: number; seed?: number } = {},
  ): void {
    const nEstimators = opts.nEstimators ?? 32;
    this.learningRate = opts.learningRate ?? 0.12;
    const maxDepth = opts.maxDepth ?? 3;
    const regLambda = opts.regLambda ?? 1.5;
    const rng = mulberry32(opts.seed ?? 108);

    this.numFeatures = X[0]?.length ?? 0;
    this.trees = [];
    this.baseScore = y.length > 0 ? y.reduce((a, b) => a + b, 0) / y.length : 0;
    if (X.length === 0 || this.numFeatures === 0) return;

    const preds = new Array<number>(X.length).fill(this.baseScore);
    const allIdx = Array.from({ length: X.length }, (_, i) => i);

    for (let m = 0; m < nEstimators; m++) {
      const residuals = y.map((yi, i) => yi - preds[i]);
      const tree = buildCartTree(
        X,
        residuals,
        allIdx,
        0,
        maxDepth,
        2,
        this.numFeatures,
        regLambda,
        rng,
      );
      this.trees.push(tree);
      for (let i = 0; i < X.length; i++) {
        preds[i] += this.learningRate * predictSingleTree(tree, X[i]);
      }
    }
  }

  predictRow(x: number[]): number {
    let pred = this.baseScore;
    for (const tree of this.trees) {
      pred += this.learningRate * predictSingleTree(tree, x);
    }
    return pred;
  }

  predict(X: number[][]): number[] {
    return X.map((row) => this.predictRow(row));
  }

  explainRowShap(x: number[]): { baseValue: number; shapValues: number[] } {
    const shap = new Array<number>(this.numFeatures).fill(0);
    let expectedSum = this.baseScore;
    for (const tree of this.trees) {
      expectedSum += this.learningRate * treeExpectedValue(tree);
      const phi = computeSingleTreeShap(tree, x, this.numFeatures);
      for (let i = 0; i < this.numFeatures; i++) {
        shap[i] += this.learningRate * phi[i];
      }
    }
    return { baseValue: expectedSum, shapValues: shap };
  }
}

function treeExpectedValue(node: TreeNode): number {
  if (node.isLeaf) return node.value;
  const totalCover = Math.max(1, node.cover);
  const leftVal = node.left ? (node.left.cover / totalCover) * treeExpectedValue(node.left) : 0;
  const rightVal = node.right ? (node.right.cover / totalCover) * treeExpectedValue(node.right) : 0;
  return leftVal + rightVal;
}

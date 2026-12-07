/**
 * Linear Programming Water Distribution Decision-Support Solver.
 *
 * Solves the bounded resource-allocation Linear Program:
 *   Maximize:   sum_i w_i * alloc_i   (equivalently minimize weighted unmet demand sum_i w_i * (demand_i - alloc_i))
 *   Subject to: sum_i alloc_i <= totalAvailableSupply
 *               minEssential_i <= alloc_i <= demand_i   (or uncapped if allowSurplus = true)
 *
 * Because this LP has a single global knapsack supply constraint and per-locality box constraints,
 * ordering marginal capacity increments by descending priority weight w_i yields the exact
 * Simplex / KKT optimal solution with zero duality gap.
 */

export interface LocalityAllocationInput {
  locality: string;
  projected_demand: number;
  current_supply: number | null;
  min_essential_supply: number;
  priority_weight: number;
}

export interface LocalityAllocationOutput {
  locality: string;
  projected_demand: number;
  current_supply: number | null;
  min_essential_supply: number;
  priority_weight: number;
  recommended_allocation: number;
  allocation_delta: number | null;
  shortage_before: number | null;
  shortage_after: number;
  deficit_pct_after: number;
  status: 'increased' | 'decreased' | 'unchanged' | 'newly_allocated';
  is_priority_intervention: boolean;
}

export interface OptimizationResult {
  solver_method: string;
  solver_status: 'optimal' | 'infeasible_floors_scaled' | 'surplus_available';
  total_projected_demand: number;
  total_available_supply: number;
  total_shortage_before: number | null;
  total_shortage_after: number;
  improvement_pct: number | null;
  assumptions_note: string;
  explanation: string;
  allocations: LocalityAllocationOutput[];
}

export function solveWaterAllocationLP(
  inputs: LocalityAllocationInput[],
  totalAvailableSupply: number,
  options: { allowSurplusAboveDemand?: boolean; hasPhysicalPipeConstraints?: boolean } = {},
): OptimizationResult {
  const safeSupply = Math.max(0, totalAvailableSupply);
  const totalDemand = inputs.reduce((s, r) => s + Math.max(0, r.projected_demand), 0);

  if (inputs.length === 0) {
    return {
      solver_method: 'Bounded Linear Programming (KKT Exact Simplex)',
      solver_status: 'optimal',
      total_projected_demand: 0,
      total_available_supply: safeSupply,
      total_shortage_before: 0,
      total_shortage_after: 0,
      improvement_pct: 0,
      assumptions_note: 'No localities provided.',
      explanation: 'No locality demand inputs were available to optimize.',
      allocations: [],
    };
  }

  // Clamp essential floors so floor_i <= demand_i
  const floors = inputs.map((r) => Math.max(0, Math.min(r.min_essential_supply, Math.max(0, r.projected_demand))));
  const demands = inputs.map((r) => Math.max(0, r.projected_demand));
  const weights = inputs.map((r) => Math.max(0.01, r.priority_weight));

  const totalFloors = floors.reduce((a, b) => a + b, 0);
  const alloc = new Array<number>(inputs.length).fill(0);
  let solverStatus: OptimizationResult['solver_status'] = 'optimal';
  let remaining = safeSupply;

  if (totalFloors > safeSupply + 1e-6) {
    // Minimum essential requirements exceed total supply: scale proportionally by weighted floor
    solverStatus = 'infeasible_floors_scaled';
    const weightedFloorSum = floors.reduce((acc, fl, i) => acc + fl * weights[i], 0);
    if (weightedFloorSum > 1e-9) {
      for (let i = 0; i < inputs.length; i++) {
        alloc[i] = safeSupply * ((floors[i] * weights[i]) / weightedFloorSum);
      }
    } else {
      for (let i = 0; i < inputs.length; i++) {
        alloc[i] = safeSupply / inputs.length;
      }
    }
    remaining = 0;
  } else {
    // 1. Satisfy minimum essential supply constraints
    for (let i = 0; i < inputs.length; i++) {
      alloc[i] = floors[i];
      remaining -= floors[i];
    }

    // 2. Allocate remaining supply to highest priority_weight localities up to demand_i
    // Group equal weights to split marginal ties proportionally by remaining unmet demand
    const order = inputs.map((_, i) => i).sort((a, b) => weights[b] - weights[a]);
    let idx = 0;
    while (idx < order.length && remaining > 1e-7) {
      const currentWeight = weights[order[idx]];
      const tier: number[] = [];
      while (idx < order.length && Math.abs(weights[order[idx]] - currentWeight) < 1e-9) {
        tier.push(order[idx]);
        idx++;
      }
      const tierRemainingNeed = tier.reduce((acc, i) => acc + Math.max(0, demands[i] - alloc[i]), 0);
      if (tierRemainingNeed <= 1e-9) continue;

      if (remaining >= tierRemainingNeed) {
        for (const i of tier) {
          alloc[i] = demands[i];
        }
        remaining -= tierRemainingNeed;
      } else {
        // Fractional simplex allocation within tied priority tier proportional to unmet demand
        for (const i of tier) {
          const need = Math.max(0, demands[i] - alloc[i]);
          alloc[i] += remaining * (need / tierRemainingNeed);
        }
        remaining = 0;
      }
    }

    // 3. If supply exceeds total demand, either keep unallocated reserve or distribute surplus
    if (remaining > 1e-5 && options.allowSurplusAboveDemand) {
      solverStatus = 'surplus_available';
      const totalWeights = weights.reduce((a, b) => a + b, 0);
      for (let i = 0; i < inputs.length; i++) {
        alloc[i] += remaining * (weights[i] / totalWeights);
      }
    } else if (remaining > 1e-5) {
      solverStatus = 'surplus_available';
    }
  }

  const hasCurrentSupply = inputs.some((r) => r.current_supply !== null && r.current_supply !== undefined);
  let totalShortageBefore: number | null = hasCurrentSupply ? 0 : null;
  let totalShortageAfter = 0;

  // Also compute weighted unmet demand before vs after if current supply is known
  let weightedShortageBefore = 0;
  let weightedShortageAfter = 0;

  const allocations: LocalityAllocationOutput[] = inputs.map((r, i) => {
    const rec = Number(alloc[i].toFixed(3));
    const demand = Number(demands[i].toFixed(3));
    const shortageAfter = Number(Math.max(0, demand - rec).toFixed(3));
    totalShortageAfter += shortageAfter;
    weightedShortageAfter += shortageAfter * weights[i];

    const cur = r.current_supply !== null && r.current_supply !== undefined ? Number(r.current_supply.toFixed(3)) : null;
    const shortageBefore = cur !== null ? Number(Math.max(0, demand - cur).toFixed(3)) : null;
    if (shortageBefore !== null && totalShortageBefore !== null) {
      totalShortageBefore += shortageBefore;
      weightedShortageBefore += shortageBefore * weights[i];
    }

    const delta = cur !== null ? Number((rec - cur).toFixed(3)) : null;
    const deficitPctAfter = demand > 1e-6 ? Number(((shortageAfter / demand) * 100).toFixed(2)) : 0;

    let status: LocalityAllocationOutput['status'] = 'newly_allocated';
    if (delta !== null) {
      if (delta > 0.05) status = 'increased';
      else if (delta < -0.05) status = 'decreased';
      else status = 'unchanged';
    }

    return {
      locality: r.locality,
      projected_demand: demand,
      current_supply: cur,
      min_essential_supply: Number(floors[i].toFixed(3)),
      priority_weight: Number(weights[i].toFixed(2)),
      recommended_allocation: rec,
      allocation_delta: delta,
      shortage_before: shortageBefore,
      shortage_after: shortageAfter,
      deficit_pct_after: deficitPctAfter,
      status,
      is_priority_intervention: deficitPctAfter >= 10 || (delta !== null && delta > 0.5),
    };
  });

  totalShortageAfter = Number(totalShortageAfter.toFixed(3));
  if (totalShortageBefore !== null) {
    totalShortageBefore = Number(totalShortageBefore.toFixed(3));
  }

  let improvementPct: number | null = null;
  if (totalShortageBefore !== null && totalShortageBefore > 1e-6) {
    // Measure reduction in weighted unmet demand (primary LP objective)
    improvementPct = Number((((weightedShortageBefore - weightedShortageAfter) / weightedShortageBefore) * 100).toFixed(2));
  } else if (totalShortageBefore === 0 && totalShortageAfter === 0) {
    improvementPct = 0;
  }

  const assumptionsNote = options.hasPhysicalPipeConstraints
    ? 'Uses user-specified minimum essential floors, priority weights, and infrastructure constraints.'
    : 'Uses simplified demand-priority Linear Programming assumptions; physical pipe capacities, pumping head, and reservoir routing constraints are not present in the dataset.';

  const increasedCount = allocations.filter((a) => a.status === 'increased').length;
  const decreasedCount = allocations.filter((a) => a.status === 'decreased').length;

  let explanation = '';
  if (solverStatus === 'infeasible_floors_scaled') {
    explanation = `Combined minimum essential requirements (${totalFloors.toFixed(2)}) exceed available supply (${safeSupply.toFixed(2)}). Essential floors were proportionally scaled by locality priority weights.`;
  } else if (totalShortageAfter <= 1e-3) {
    explanation = `Available supply (${safeSupply.toFixed(2)}) fully covers total projected demand (${totalDemand.toFixed(2)}) across all ${inputs.length} localities with ${(safeSupply - totalDemand).toFixed(2)} reserve margin.`;
  } else {
    explanation = `LP solver minimized priority-weighted unmet demand under a ${safeSupply.toFixed(2)} supply cap (${increasedCount} locality/ies increased, ${decreasedCount} reduced from baseline). Residual system deficit is ${totalShortageAfter.toFixed(2)}.`;
  }

  return {
    solver_method: 'Bounded Linear Programming (KKT Exact Simplex)',
    solver_status: solverStatus,
    total_projected_demand: Number(totalDemand.toFixed(3)),
    total_available_supply: Number(safeSupply.toFixed(3)),
    total_shortage_before: totalShortageBefore,
    total_shortage_after: totalShortageAfter,
    improvement_pct: improvementPct,
    assumptions_note: assumptionsNote,
    explanation,
    allocations,
  };
}

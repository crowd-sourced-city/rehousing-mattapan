import { useEffect, useMemo, useState } from 'react';
import { loadAxonIndex } from '../axon/load';
import { aduSolids } from '../axon/adu';
import { buildScene } from '../axon/render';
import type { AxonModel } from '../axon/generate';
import type { Parcel, PlanSpec } from '../rules/types';

/**
 * Isometric 3D sketch of the parcel's existing buildings, drawn from the site's own
 * geometry, with the option's proposed ADU in pink. The number of floors comes from the
 * user's answer, falling back to city records.
 */
export function AxonView({ parcel, stories, plan }: { parcel: Parcel; stories: number | undefined; plan: PlanSpec }) {
  const [state, setState] = useState<{ status: 'loading' } | { status: 'error'; message: string } | { status: 'ready'; model: AxonModel }>({
    status: 'loading',
  });
  const floors = Math.max(1, Math.floor(stories ?? parcel.stories ?? 1));

  useEffect(() => {
    let cancelled = false;
    if (parcel.frontAngle == null) return undefined;
    loadAxonIndex()
      .then((index) => {
        if (cancelled) return;
        const model = index.generate({
          id: parcel.id,
          frontAngle: parcel.frontAngle!,
          stories: floors,
          roofType: parcel.roofType ?? null,
        });
        setState({ status: 'ready', model });
      })
      .catch((e: unknown) => {
        if (!cancelled) setState({ status: 'error', message: String(e) });
      });
    return () => {
      cancelled = true;
    };
  }, [parcel.id, parcel.frontAngle, parcel.roofType, floors]);

  const scene = useMemo(
    () =>
      state.status === 'ready'
        ? buildScene(state.model, { extra: aduSolids(plan, state.model), kind: plan.kind })
        : null,
    [state, plan],
  );

  if (parcel.frontAngle == null) {
    return <p className="plan-caption">A 3D sketch isn’t available for this lot yet.</p>;
  }
  if (state.status === 'error') {
    return <p className="plan-caption">Couldn’t load the 3D sketch: {state.message}</p>;
  }
  if (!scene) {
    return <p className="plan-caption">Drawing your lot…</p>;
  }
  const { x, y, w, h } = scene.viewBox;
  return (
    <svg
      viewBox={`${x} ${y} ${w} ${h}`}
      role="img"
      aria-label="3D sketch of your lot and existing buildings"
      style={{ width: '100%', height: 'auto', display: 'block' }}
    >
      {scene.polys.map((p, i) => (
        <polygon key={i} points={p.points} fill={p.fill} fillOpacity={p.opacity} stroke={p.stroke} strokeWidth={0.6} strokeLinejoin="round" />
      ))}

    </svg>
  );
}

import { forwardRef, createElement, type ComponentPropsWithoutRef } from 'react';
import type { Icon as PhosphorIcon } from '@phosphor-icons/react';

export type IconMotionPreset =
  | 'spin-gear'
  | 'swing'
  | 'pulse-beat'
  | 'float'
  | 'tick'
  | 'search-tilt'
  | 'nudge-up'
  | 'nudge-down'
  | 'nudge-left'
  | 'nudge-right'
  | 'swap-spin'
  | 'chart-rise'
  | 'bot-nod'
  | 'open-book'
  | 'lock-snap'
  | 'pop'
  | 'wiggle'
  | 'globe-turn'
  | 'spark-glow'
  | 'press'
  | 'brand';

type ExtraIconProps = ComponentPropsWithoutRef<PhosphorIcon> & {
  'data-be-icon'?: string;
};

/**
 * Wraps a Phosphor icon with a semantic `data-be-icon` preset so CSS can drive
 * realistic GPU-composited motion (calm ambient life + crisp hover/press action)
 * without adding extra wrapper DOM nodes or JS timers.
 */
export function withIconMotion(
  Icon: PhosphorIcon,
  preset: IconMotionPreset,
  displayName?: string,
): PhosphorIcon {
  const Wrapped = forwardRef<SVGSVGElement, ExtraIconProps>(function AnimatedIcon(
    { 'data-be-icon': customPreset, ...props },
    ref,
  ) {
    return createElement(Icon, {
      ...props,
      ref,
      'data-be-icon': customPreset ?? preset,
    } as ComponentPropsWithoutRef<PhosphorIcon>);
  });

  Wrapped.displayName = displayName ?? Icon.displayName ?? Icon.name ?? 'AnimatedIcon';
  return Wrapped as unknown as PhosphorIcon;
}

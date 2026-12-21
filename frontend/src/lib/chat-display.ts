import { z } from 'zod';
import { useStored, useStoredValue } from './remember';

/** Settings › General › Chat › Render math: LaTeX in the agent's replies typeset, per browser. Off by default, as t3code. */
export const RENDER_MATH_KEY = 'chat.render-math';
/** Settings › General › Chat › Wrap code: code blocks wrap long lines by default, per browser; each block can switch. */
export const WRAP_CODE_KEY = 'chat.wrap-code';

export const useRenderMath = () => useStoredValue(RENDER_MATH_KEY, z.boolean(), false);
export const useRenderMathSetting = () => useStored(RENDER_MATH_KEY, z.boolean(), false);
export const useWrapCode = () => useStoredValue(WRAP_CODE_KEY, z.boolean(), true);
export const useWrapCodeSetting = () => useStored(WRAP_CODE_KEY, z.boolean(), true);

import { type ButtonHTMLAttributes, forwardRef } from 'react';

type Variant = 'primary' | 'secondary' | 'ghost' | 'plain';

const variants: Record<Variant, string> = {
  primary:
    'border-accent bg-accent text-on-fill shadow-(--shadow-cta) hover:bg-accent-600 active:bg-accent-700 disabled:border-neutral-300 disabled:bg-neutral-300 disabled:text-neutral-700 disabled:hover:bg-neutral-300',
  secondary: 'border-divider bg-card shadow-sm hover:bg-neutral-200',
  ghost: 'border-transparent text-accent hover:bg-accent/10',
  plain: 'border-transparent bg-transparent text-text hover:bg-neutral-200',
};

export type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; icon?: boolean };

/** A Button's classes, for a button another component draws, such as a menu's, so it looks the same everywhere. */
export function buttonClasses({
  variant = 'secondary',
  icon = false,
  className = '',
}: {
  variant?: Variant;
  icon?: boolean;
  className?: string;
}): string {
  const size = icon ? 'size-9 justify-center p-0' : 'px-4 py-2';
  return `inline-flex cursor-pointer items-center gap-2 whitespace-nowrap rounded-md border font-heading text-sm font-semibold transition-[background-color,box-shadow,transform] duration-150 active:translate-y-px disabled:cursor-not-allowed disabled:opacity-60 disabled:shadow-none disabled:active:translate-y-0 ${variants[variant]} ${size} ${className}`;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'secondary', icon = false, className = '', type = 'button', ...props },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      data-slot="button"
      className={buttonClasses({ variant, icon, className })}
      {...props}
    />
  );
});

/** A small turning ring for a button whose work is still going. */
export function Spinner() {
  return (
    <span
      aria-hidden
      className="inline-block size-3 flex-none animate-spin rounded-full border-2 border-current border-t-transparent"
    />
  );
}

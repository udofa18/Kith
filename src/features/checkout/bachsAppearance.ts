/**
 * Maps Kith's design tokens to the Bachs Elements Appearance API. Bachs checks colors for
 * contrast inside its iframes and adjusts text automatically if needed.
 */

const FONT_STACK = "'Plus Jakarta Sans', ui-sans-serif, system-ui, sans-serif";

export const BACHS_FONTS = [
  {
    cssSrc: 'https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;500;600;700&display=swap',
  },
];

export function bachsAppearance() {
  const light =
    typeof document !== 'undefined' && document.documentElement.classList.contains('light');
  if (light) {
    return {
      theme: 'bachs',
      labels: 'above',
      inputs: 'spaced',
      variables: {
        colorPrimary: '#c9452a',
        colorBackground: '#fffaf2',
        colorText: '#211a28',
        colorTextSecondary: '#6a5e70',
        colorDanger: '#b23a24',
        colorSuccess: '#1f7a5c',
        fontFamily: FONT_STACK,
        fontSizeBase: '15px',
        borderRadius: '12px',
      },
    };
  }
  return {
    theme: 'night',
    labels: 'above',
    inputs: 'spaced',
    variables: {
      colorPrimary: '#ff6b4a',
      colorBackground: '#15101d',
      colorText: '#f7f2e8',
      colorTextSecondary: '#b9afc2',
      colorDanger: '#ff8f8f',
      colorSuccess: '#82e6c8',
      fontFamily: FONT_STACK,
      fontSizeBase: '15px',
      borderRadius: '12px',
    },
  };
}

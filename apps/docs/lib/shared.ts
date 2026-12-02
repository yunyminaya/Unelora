export const docsRoute = '/docs';
export const docsImageRoute = '/og/docs';
export const docsContentRoute = '/llms.mdx/docs';
export const appName = 'Unelora Docs';
export const siteUrl = process.env.NEXT_PUBLIC_SITE_URL
  ?? (process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : 'https://unelora.com');

export const gitConfig = {
  user: 'yunyminaya',
  repo: 'Unelora',
  branch: 'main',
};

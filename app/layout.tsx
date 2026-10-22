import type { Metadata, Viewport } from 'next';
import './globals.css';

export const metadata: Metadata = {
  metadataBase: new URL('https://visionai-vn.vercel.app'),
  title: 'VisionAI · Nhận diện hành vi trên web',
  description: 'Nhận diện tư thế, điện thoại và hành vi nguy hiểm trực tiếp trong trình duyệt.',
  // public/favicon.svg already ships and proxy.ts exempts it from the auth
  // redirect. Without this declaration the browser falls back to probing
  // /favicon.ico, which no build produces — a guaranteed 404 on every page load.
  // iOS ignores an SVG home-screen icon and shows a page screenshot instead, so
  // the apple icon is the same mark as an opaque 180x180 PNG.
  icons: {
    icon: '/favicon.svg',
    shortcut: '/favicon.svg',
    apple: { url: '/apple-touch-icon.png', sizes: '180x180', type: 'image/png' },
  },
  // Added to the iPhone home screen, the dashboard opens full screen with its
  // own name instead of inside a Safari tab. The manifest is public (proxy.ts):
  // browsers fetch it without the session cookie.
  manifest: '/manifest.webmanifest',
  appleWebApp: { capable: true, title: 'VisionAI', statusBarStyle: 'black' },
  robots: {
    index: false,
    follow: false,
    nocache: true,
    googleBot: { index: false, follow: false, noimageindex: true },
  },
  openGraph: {
    title: 'VisionAI',
    description: 'Nhận diện hành vi trực tiếp trên trình duyệt',
    url: '/',
    siteName: 'VisionAI',
    locale: 'vi_VN',
    type: 'website',
    images: [{ url: '/og.png', width: 1536, height: 1024, alt: 'VisionAI' }],
  },
  twitter: {
    card: 'summary_large_image',
    title: 'VisionAI',
    description: 'Nhận diện hành vi trực tiếp trên trình duyệt',
    images: ['/og.png'],
  },
};

export const viewport: Viewport = {
  themeColor: '#050914',
  colorScheme: 'dark',
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="vi">
      <body className="antialiased">{children}</body>
    </html>
  );
}

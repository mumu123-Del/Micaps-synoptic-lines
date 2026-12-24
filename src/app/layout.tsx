import type { Metadata, Viewport } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: '天气系统线客观分析',
  description: '基于物理特征与规则自动识别并绘制槽线、切变线、辐合线和锋线，支持 GFS 与 MICAPS 格点资料。',
};

export const viewport: Viewport = { width: 'device-width', initialScale: 1 };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="zh-CN">
      <body className="font-sans antialiased">{children}</body>
    </html>
  );
}

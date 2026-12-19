import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "BidaFlow - Quản lý quán bida",
  applicationName: "BidaFlow",
  description: "Quản lý bàn, đặt bàn, phiên chơi, order, hóa đơn, kho và ca làm việc.",
  icons: {
    icon: [{ url: "/brand-logo.webp", type: "image/webp" }],
    shortcut: "/brand-logo.webp",
    apple: "/brand-logo.webp",
  },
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

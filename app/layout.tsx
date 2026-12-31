import type { Metadata } from "next";
import type { ReactNode } from "react";
import "./globals.css";

export const metadata: Metadata = {
  title: "MIDNIGHT STUDIO · 아이돌의 작업실",
  description: "민수와 나누는 조용한 이야기, 일정과 기억이 머무는 작업실",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="ko">
      <body>{children}</body>
    </html>
  );
}

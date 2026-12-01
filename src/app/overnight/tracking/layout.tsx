import type { Metadata } from "next";

// page.tsx 가 클라이언트 컴포넌트라 metadata 를 내보낼 수 없어 제목만 여기서 둔다
export const metadata: Metadata = { title: "포착 종목 추적" };

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}

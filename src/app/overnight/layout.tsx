import type { Metadata } from "next";

// page.tsx 가 클라이언트 컴포넌트라 metadata 를 내보낼 수 없어 제목만 여기서 둔다.
// 문자열 title 은 하위(tracking)의 템플릿을 끊으므로 template 을 다시 준다.
export const metadata: Metadata = {
  title: { default: "오버나이트 관심목록", template: "%s | Stockker" },
};

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}

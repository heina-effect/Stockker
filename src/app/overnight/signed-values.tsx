// 저장된 문구 안에서도 부호가 붙은 수치만 칠한다. 날짜의 하이픈과 반올림된 0은 등락이 아니다.
export function SignedValues({ children }: { children: string }) {
  return children.split(/(?<![\w.])([+−-]\d+(?:\.\d+)?%p?)/u).map((part, i) => {
    if (i % 2 === 0) return part;
    const value = parseFloat(part.replace("−", "-"));
    return <span key={i} className={signedColor(value)}>{value === 0 ? part.slice(1) : part}</span>;
  });
}

export function signedColor(value: number) {
  // 국내 관례: 상승 빨강, 하락 파랑. 작은 글자 대비 때문에 -700/-400
  if (value > 0) return "text-red-700 dark:text-red-400";
  if (value < 0) return "text-blue-700 dark:text-blue-400";
  return "text-slate-500 dark:text-zinc-400";
}

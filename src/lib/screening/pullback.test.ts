import { describe, expect, it } from "vitest";
import { atrBefore, closesByDate, detectRallyEndingAt, firstBoxBreak, nextFibLevel, pickLatestEvent, priceBox, simulateWatch, splitWatchGroups, stopLossNote, triggerPrices, watchGroup, watchTags, type Bar } from "./pullback";

// SFA반도체(036540) 확정 일봉(수정주가) 2026-09-01~11-20, 2026-11-23 KIS 조회값을 고정했다.
// 코드 동작 확인용이다. 이 결과에 맞춰 기준값을 바꾸지 않는다(36).
// [날짜, 시가, 고가, 저가, 종가, 거래량]
const SFA_RAW: [string, number, number, number, number, number][] = [
  ["20260901", 5790, 6050, 5650, 5860, 2141642],
  ["20260902", 5660, 5980, 5650, 5800, 1564571],
  ["20260903", 5930, 5960, 5570, 5620, 1242870],
  ["20260904", 5640, 5720, 5500, 5610, 1194742],
  ["20260907", 5780, 6130, 5730, 6010, 3150360],
  ["20260908", 5990, 6320, 5720, 6040, 3887790],
  ["20260909", 6040, 6830, 6010, 6630, 6474561],
  ["20260910", 6600, 7160, 6600, 7110, 12476731],
  ["20260911", 6900, 7180, 6820, 7040, 2709910],
  ["20260914", 6850, 7790, 6820, 7530, 6972922],
  ["20260915", 7460, 9060, 7400, 8600, 17692195],
  ["20260916", 8470, 8990, 8150, 8920, 8402346],
  ["20260917", 8970, 9110, 8560, 8650, 4052496],
  ["20260918", 8780, 9090, 8750, 9020, 4928002],
  ["20260921", 9050, 11080, 9010, 10550, 27724880],
  ["20260922", 10730, 11160, 10300, 10620, 15069092],
  ["20260923", 10710, 10900, 10260, 10570, 6183347],
  ["20260928", 10470, 10680, 10350, 10570, 3882888],
  ["20260929", 10450, 10770, 10320, 10550, 4075063],
  ["20260930", 10680, 10970, 10470, 10780, 5135701],
  ["20261001", 10780, 11850, 10650, 11000, 14464924],
  ["20261002", 11000, 11750, 10880, 11370, 6949617],
  ["20261006", 11490, 12370, 11370, 11730, 10162577],
  ["20261007", 11620, 11650, 11100, 11340, 4278435],
  ["20261008", 11400, 11870, 11320, 11580, 5204213],
  ["20261012", 11470, 11550, 10740, 10840, 3473428],
  ["20261013", 10400, 11390, 10300, 11320, 5994511],
  ["20261014", 11330, 11400, 10180, 10360, 4164530],
  ["20261015", 9800, 9950, 8760, 9060, 5457850],
  ["20261016", 9240, 9730, 8590, 9400, 4959936],
  ["20261019", 8860, 9240, 8720, 9090, 3504890],
  ["20261020", 9040, 9190, 8650, 8890, 2660259],
  ["20261021", 9020, 9710, 8690, 9450, 5090373],
  ["20261022", 9300, 9510, 8830, 8890, 2763689],
  ["20261023", 8610, 8980, 8340, 8740, 2208601],
  ["20261026", 8450, 8610, 8130, 8130, 2389167],
  ["20261027", 8400, 8980, 8400, 8720, 2715574],
  ["20261028", 9010, 9510, 8930, 8980, 4519026],
  ["20261029", 9000, 9370, 8580, 8860, 2995477],
  ["20261030", 8400, 8500, 7980, 8100, 2016824],
  ["20261102", 7980, 8210, 7890, 8060, 1531129],
  ["20261103", 7900, 7900, 7320, 7350, 1721343],
  ["20261104", 7620, 8090, 7395, 7710, 2931933],
  ["20261105", 7480, 7550, 6540, 6600, 2853040],
  ["20261106", 5660, 6240, 5660, 6030, 2457687],
  ["20261109", 6030, 7280, 5950, 6910, 6277504],
  ["20261110", 7530, 8180, 7480, 7820, 7812513],
  ["20261111", 7820, 8570, 7700, 8510, 5647576],
  ["20261112", 8510, 8900, 8230, 8750, 7927164],
  ["20261113", 9160, 9900, 8890, 9090, 7555194],
  ["20261116", 9120, 9120, 8180, 8230, 3099246],
  ["20261117", 8100, 8720, 7700, 8070, 4757805],
  ["20261118", 8410, 8630, 7950, 8440, 3142422],
  ["20261119", 8420, 8970, 8040, 8970, 2861449],
  ["20261120", 8340, 8620, 7870, 8110, 3211183]
];
const SFA: Bar[] = SFA_RAW.map(([date, open, high, low, close, volume]) => ({ date, open, high, low, close, volume }));

describe("눌림 감시 — SFA반도체 11/03~11/20 고정 입력", () => {
  const r = simulateWatch(SFA);

  it("상승 구간 11/09~11/13(고점 9,900)을 잡는다 — 고점이 갱신될 때마다 다시 잡았다", () => {
    expect(r.rallies.map((x) => x.id)).toEqual(["20261106-20261111", "20261106-20261112", "20261109-20261113"]);
    const last = r.rallies.at(-1)!;
    expect(last).toMatchObject({ startDate: "20261109", peakDate: "20261113", startLow: 5950, peak: 9900 });
    expect(last.atr20).toBeCloseTo(864, 6);
    expect(last.atrMultiple).toBeCloseTo(3950 / 864, 6);
  });

  it("11/20 기준 깊이 55.7%, 상태 pullback, 재돌파 가격 9,120", () => {
    expect(r.snapshot).toMatchObject({ date: "20261120", rallyId: "20261109-20261113", state: "pullback", pullbackLow: 7700, pullbackHigh: 9120, pullbackDays: 5 });
    expect(r.snapshot!.depth).toBeCloseTo((9900 - 7700) / 3950, 9);
    expect(nextFibLevel(r.snapshot!)).toEqual({ level: "61.8", price: 9900 - 0.618 * 3950 });
  });

  it("닿은 선: 11/16 23.6·38.2, 11/17 50. 61.8·78.6 과 rebound·rebreak 는 없다", () => {
    expect(r.events.map((e) => [e.date, e.type])).toEqual([
      ["20261116", "level_touch_23.6"],
      ["20261116", "level_touch_38.2"],
      ["20261117", "level_touch_50"],
    ]);
    expect(r.events.every((e) => e.rallyId === "20261109-20261113" && e.atr20 === 864)).toBe(true);
    expect(r.events[2]).toMatchObject({ close: 8070, price: 7925 });
  });
});

// 합성 봉. 기본 봉: 시가=종가=1000, 고저 1000±half, 거래량 1000 → TR = 2×half, ATR20 = 2×half
let day = 0;
const d = () => String(20260101 + day++);
function base(n: number, half = 5): Bar[] {
  return Array.from({ length: n }, () => ({ date: d(), open: 1000, high: 1000 + half, low: 1000 - half, close: 1000, volume: 1000 }));
}
const bar = (open: number, high: number, low: number, close: number, volume: number): Bar => ({ date: d(), open, high, low, close, volume });
// 30봉 기반(ATR 10) + 3봉 상승(시작 저가 995 → 고점 1100, 거래량 2배). 상승폭 105 = 10.5 ATR
// 선 가격: 23.6 1075.22 / 38.2 1059.89 / 50 1047.5 / 61.8 1035.11 / 78.6 1017.47
function rallied(): Bar[] {
  day = 0;
  return [
    ...base(30),
    bar(1000, 1040, 995, 1035, 2000),
    bar(1035, 1070, 1030, 1065, 2000),
    bar(1065, 1100, 1060, 1095, 2000),
  ];
}
const types = (bars: Bar[]) => simulateWatch(bars, 21).events.map((e) => e.type);

describe("눌림 감시 — 상승 구간 인식", () => {
  it("같은 % 상승이어도 ATR 이 작은 종목만 상승 구간이다", () => {
    day = 0;
    const calm = [...base(30, 5), bar(1000, 1100, 995, 1095, 2000)]; // ATR 10, 상승 105 = 10.5 ATR
    day = 0;
    const wild = [...base(30, 30), bar(1000, 1100, 995, 1095, 2000)]; // ATR 60, 상승 105 = 1.75 ATR
    expect(detectRallyEndingAt(calm, 30)).not.toBeNull();
    expect(detectRallyEndingAt(wild, 30)).toBeNull();
  });

  it("ATR20 은 상승 시작 이전 20봉으로 잰다 — 상승 봉이 ATR 을 부풀리지 않는다", () => {
    const bars = rallied();
    expect(atrBefore(bars, 30)).toBe(10);
    expect(simulateWatch(bars, 21).rallies.at(-1)).toMatchObject({ startIndex: 30, peak: 1100, startLow: 995, atr20: 10 });
  });

  describe("창 안 저점·고점 순서(37)", () => {
    it("3 ATR 이상 음봉 1봉은 상승 구간이 아니다", () => {
      day = 0;
      const bars = [...base(30), bar(1095, 1100, 990, 1000, 2000)]; // 폭 110 = 11 ATR, 종가 < 시가
      expect(detectRallyEndingAt(bars, 30)).toBeNull();
    });

    it("같은 폭의 양봉 1봉은 상승 구간이다", () => {
      day = 0;
      const bars = [...base(30), bar(1000, 1100, 995, 1095, 2000)];
      expect(detectRallyEndingAt(bars, 30)).toMatchObject({ startIndex: 30, peakIndex: 30 });
    });

    it("시가 = 종가인 1봉도 아니다(양봉만)", () => {
      day = 0;
      const bars = [...base(30), bar(1050, 1100, 990, 1050, 2000)];
      expect(detectRallyEndingAt(bars, 30)).toBeNull();
    });

    it("창의 저점이 고점 뒤에 오면 아니다", () => {
      day = 0;
      // 첫 봉 고점 1100, 둘째 봉 저점 990 — 고점 뒤 하락 창. 1봉 창(첫 봉)도 음봉이라 아니다
      const bars = [...base(30), bar(1090, 1100, 1000, 1010, 2000), bar(1010, 1012, 990, 995, 2000)];
      expect(detectRallyEndingAt(bars, 31)).toBeNull();
    });

    it("저점이 고점보다 앞이면 2봉 창으로 잡는다", () => {
      day = 0;
      const bars = [...base(30), bar(1000, 1010, 995, 1005, 2000), bar(1005, 1100, 1004, 1006, 2000)];
      expect(detectRallyEndingAt(bars, 31)).toMatchObject({ startIndex: 30, peakIndex: 31, startLow: 995 });
    });
  });

  it("거래량이 직전 20봉 평균의 1.5배 미만이면 상승 구간이 아니다", () => {
    day = 0;
    const bars = [...base(30), bar(1000, 1100, 995, 1095, 1499)];
    expect(detectRallyEndingAt(bars, 30)).toBeNull();
  });
});

describe("눌림 감시 — 상태와 사건", () => {
  it("고점 당일·다음날은 rally, 그 뒤 깊이 ≤ 61.8% 면 pullback", () => {
    const bars = rallied();
    expect(simulateWatch(bars, 21).snapshot?.state).toBe("rally");
    bars.push(bar(1090, 1095, 1080, 1085, 800));
    expect(simulateWatch(bars, 21).snapshot?.state).toBe("rally");
    bars.push(bar(1085, 1085, 1070, 1075, 800));
    const s = simulateWatch(bars, 21).snapshot!;
    expect(s.state).toBe("pullback");
    expect(s.depth).toBeCloseTo(30 / 105, 9);
  });

  it("고점 갱신 시 상승 구간을 다시 잡고, 사건도 새 구간에서 다시 센다", () => {
    const bars = rallied();
    bars.push(bar(1090, 1095, 1070, 1075, 800)); // 23.6 닿음
    bars.push(bar(1075, 1110, 1074, 1105, 900)); // 고점 갱신 1110
    bars.push(bar(1100, 1100, 1080, 1085, 800)); // 새 구간(995→1110, 23.6 = 1082.86)에서 23.6 닿음
    const r = simulateWatch(bars, 21);
    expect(r.rallies.at(-1)).toMatchObject({ peak: 1110, startLow: 995 });
    const touches = r.events.filter((e) => e.type === "level_touch_23.6");
    expect(touches).toHaveLength(2);
    expect(touches[0].rallyId).not.toBe(touches[1].rallyId);
  });

  it("깊이 78.6% 이하는 deep, 초과면 broken 으로 감시를 끝낸다", () => {
    const deep = rallied();
    deep.push(bar(1090, 1095, 1080, 1085, 800), bar(1080, 1080, 1018, 1020, 800)); // 깊이 82/105 = 78.1%
    const s = simulateWatch(deep, 21);
    expect(s.snapshot?.state).toBe("deep");
    expect(s.events.map((e) => e.type)).not.toContain("broken");

    const broken = rallied();
    broken.push(bar(1090, 1095, 1080, 1085, 800), bar(1080, 1080, 1017, 1020, 800)); // 83/105 = 79.05%
    const b = simulateWatch(broken, 21);
    expect(b.snapshot?.state).toBe("broken");
    expect(b.events.at(-1)).toMatchObject({ type: "broken", close: 1020, atr20: 10 });
    expect(types(broken)).toEqual(expect.arrayContaining(["level_touch_61.8", "level_touch_78.6", "broken"]));
  });

  it("고점 뒤 늦게 잡힌 상승 구간도 그날 깊이로 broken 을 본다(첫 실행 세코닉스 사례)", () => {
    day = 0;
    // 고점 봉만으로는 거래량이 1.5배에 못 미치고, 다음 날 급락 거래량으로 창 평균이 넘는다
    // 급락 봉은 폭을 좁게 둔다(1봉 창 자체가 상승 구간 조건을 만족하지 않게). 깊이 (1100−1010)/105 = 85.7%
    const bars = [...base(30), bar(1000, 1100, 995, 1090, 1400), bar(1020, 1020, 1010, 1012, 3000)];
    const r = simulateWatch(bars, 21);
    expect(r.rallies).toHaveLength(1);
    expect(r.rallies[0]).toMatchObject({ peakIndex: 30, detectedOn: bars[31].date });
    expect(r.snapshot?.state).toBe("broken");
    expect(r.events.at(-1)?.type).toBe("broken");
    // 다음 날 같은 고점을 다시 잡지 않는다
    bars.push(bar(1012, 1015, 1008, 1010, 3000));
    const next = simulateWatch(bars, 21);
    expect(next.snapshot).toBeNull();
    expect(next.events.filter((e) => e.type === "broken")).toHaveLength(1);
  });

  it("broken 다음 날에는 감시 목록에 없다", () => {
    const bars = rallied();
    bars.push(bar(1090, 1095, 1080, 1085, 800), bar(1080, 1080, 1000, 1005, 800), bar(1005, 1008, 1000, 1004, 800));
    expect(simulateWatch(bars, 21).snapshot).toBeNull();
  });

  it("고점 후 15거래일이면 expired, 14거래일이면 아직 감시 중", () => {
    const bars = rallied();
    for (let k = 0; k < 14; k++) bars.push(bar(1090, 1095, 1080, 1085, 800));
    expect(simulateWatch(bars, 21).snapshot?.state).toBe("pullback");
    bars.push(bar(1090, 1095, 1080, 1085, 800));
    const r = simulateWatch(bars, 21);
    expect(r.snapshot?.state).toBe("expired");
    expect(r.events.at(-1)?.type).toBe("expired");
  });

  describe("rebound(B) 경계 — 종가 ≥ 눌림 최저가 + 1 ATR, 거래량 ≥ 눌림 평균 × 1.5", () => {
    // 눌림 2봉: 최저가 1070, 평균 거래량 800 → 기준가 1080, 거래량 1200
    const setup = () => {
      const bars = rallied();
      bars.push(bar(1090, 1095, 1080, 1085, 800), bar(1085, 1085, 1070, 1075, 800));
      return bars;
    };
    it("둘 다 정확히 기준이면 rebound", () => {
      const bars = setup();
      bars.push(bar(1075, 1082, 1074, 1080, 1200));
      const ev = simulateWatch(bars, 21).events.find((e) => e.type === "rebound");
      expect(ev).toMatchObject({ close: 1080, price: 1080, atr20: 10 });
    });
    it("종가가 1원 모자라면 아니다", () => {
      const bars = setup();
      bars.push(bar(1075, 1082, 1074, 1079, 1200));
      expect(types(bars)).not.toContain("rebound");
    });
    it("거래량이 1주 모자라면 아니다", () => {
      const bars = setup();
      bars.push(bar(1075, 1082, 1074, 1080, 1199));
      expect(types(bars)).not.toContain("rebound");
    });
  });

  describe("rebreak(A) 경계 — 종가 > 눌림 구간 최고가", () => {
    const setup = () => {
      const bars = rallied();
      bars.push(bar(1090, 1095, 1080, 1085, 800), bar(1085, 1085, 1070, 1075, 800)); // 눌림 최고가 1095
      return bars;
    };
    it("종가가 눌림 최고가와 같으면 아니다", () => {
      const bars = setup();
      bars.push(bar(1075, 1098, 1074, 1095, 800));
      expect(types(bars)).not.toContain("rebreak");
    });
    it("넘으면 rebreak, 기준가는 눌림 최고가", () => {
      const bars = setup();
      bars.push(bar(1075, 1099, 1074, 1096, 800));
      const ev = simulateWatch(bars, 21).events.find((e) => e.type === "rebreak");
      expect(ev).toMatchObject({ close: 1096, price: 1095 });
    });
    it("고점까지 넘으면 rebreak 를 남긴 뒤 상승 구간을 다시 잡는다", () => {
      const bars = setup();
      bars.push(bar(1075, 1120, 1074, 1115, 3000));
      const r = simulateWatch(bars, 21);
      expect(r.events.map((e) => e.type)).toContain("rebreak");
      expect(r.rallies.at(-1)?.peak).toBe(1120);
    });
  });

  it("같은 상승 구간에서 같은 선은 한 번만 남긴다", () => {
    const bars = rallied();
    bars.push(bar(1090, 1095, 1070, 1075, 800), bar(1075, 1080, 1072, 1076, 800));
    expect(types(bars).filter((t) => t === "level_touch_23.6")).toHaveLength(1);
  });
});

describe("눌림 감시 — 트리거 가격(37)", () => {
  it("반등 확인가 = 눌림 최저가 + 1 ATR20, 고점 돌파가(peakBreak) = 눌림 최고가, % 는 오늘 종가 대비", () => {
    // SFA 11/23 형태: 눌림 최저가 7,700, 최고가 9,430, ATR 864, 종가 8,950
    const t = triggerPrices({ pullbackLow: 7700, pullbackHigh: 9430, close: 8950 }, 864)!;
    expect(t.rebound).toBe(8564);
    expect(t.peakBreak).toBe(9430);
    expect(t.reboundPct).toBeCloseTo((8564 / 8950 - 1) * 100, 9);
    expect(t.peakBreakPct).toBeCloseTo((9430 / 8950 - 1) * 100, 9);
  });

  it("고점 당일처럼 눌림 구간이 없으면 없다", () => {
    expect(triggerPrices({ pullbackLow: null, pullbackHigh: null, close: 1000 }, 10)).toBeNull();
  });
});

describe("stopLossNote (48 → 55 박스 기준)", () => {
  const box = (low: number, high = 1000) => ({ high, low });
  it("손절가는 박스 하단, 폭은 박스 상단 대비, B 대비 % 도 박스 하단 기준", () => {
    const s = stopLossNote(box(950), { rebound: 1000, peakBreak: 1200 });
    expect(s!.price).toBe(950);
    expect(s!.vsBox).toBeCloseTo(-5, 6);
    expect(s!.vsB).toBeCloseTo(-5, 6);
  });
  it("박스 상단 대비 −10% 는 손절 폭 큼이 아니고, 그보다 멀면 큼(고점 돌파가와 무관)", () => {
    expect(stopLossNote(box(900), { rebound: 950, peakBreak: 2000 })!.wide).toBe(false);
    expect(stopLossNote(box(899), { rebound: 950, peakBreak: 1000 })!.wide).toBe(true);
  });
  it("B ≥ 고점 돌파가면 B 를 숨기고 B 대비 % 도 없다", () => {
    const eq = stopLossNote(box(900), { rebound: 1000, peakBreak: 1000 });
    expect(eq!.bHidden).toBe(true);
    expect(eq!.vsB).toBeNull();
    expect(stopLossNote(box(900), { rebound: 999, peakBreak: 1000 })!.bHidden).toBe(false);
  });
  it("박스가 없으면 null, 트리거가 없으면 B 만 숨긴다", () => {
    expect(stopLossNote({ high: null, low: null }, { rebound: 1, peakBreak: 2 })).toBeNull();
    expect(stopLossNote(box(900), null)).toMatchObject({ price: 900, bHidden: true, vsB: null });
  });
});

describe("종가 박스 (55)", () => {
  // 고점일 P 다음부터 거래일 6개. 박스는 P+2 부터
  const cal = ["20261126", "20261127", "20261130", "20261201", "20261202", "20261203", "20261204", "20261207"];
  const c = (date: string, close: number) => ({ date, close });

  it("휴림로봇 형태: 고점 다음날 장중 고가가 높아도 박스는 P+2 부터의 종가로 잡는다", () => {
    // 형태를 본뜬 값. 고점 11-26, 11-27 장중 고가로 눌림 최고가(옛 A)가 고점 근처에 붙고, 이후 종가는 그보다 한참 아래에서 오간다
    const closes = [c("20261126", 7700), c("20261127", 7250), c("20261130", 7360), c("20261201", 7230), c("20261202", 6990), c("20261203", 7230), c("20261204", 6690), c("20261207", 7300)];
    const b = priceBox(closes, cal, "20261126", "20261207");
    expect(b).toEqual({ status: "ok", high: 7360, low: 6690, days: 6 });
    // 옛 기준(A 7,800·눌림 최저가 6,550)이면 −16.0% 로 손절 폭 큼, 박스 기준은 −9.1% 로 아니다
    const s = stopLossNote(b, { rebound: 6838.25, peakBreak: 7800 })!;
    expect(s.vsBox).toBeCloseTo((6690 / 7360 - 1) * 100, 9);
    expect(s.wide).toBe(false);
    expect(watchGroup([], s)).toBe("ready");
  });

  it("3거래일 경계: P+2·P+3 두 날이면 형성 중, P+4 까지 세 날이면 있음", () => {
    const closes = [c("20261130", 100), c("20261201", 90), c("20261202", 95)];
    expect(priceBox(closes, cal, "20261126", "20261201")).toEqual({ status: "forming", high: null, low: null, days: 2 });
    expect(priceBox(closes, cal, "20261126", "20261202")).toEqual({ status: "ok", high: 100, low: 90, days: 3 });
  });

  it("박스 없음: 고점 당일·다음날뿐이면 형성 중, 고점일·기준일이 달력에 없으면 unavailable", () => {
    expect(priceBox([c("20261126", 100), c("20261127", 99)], cal, "20261126", "20261127")).toEqual({ status: "forming", high: null, low: null, days: 0 });
    expect(priceBox([c("20261130", 1), c("20261201", 1), c("20261202", 1)], cal, "20261120", "20261202").status).toBe("unavailable");
    expect(priceBox([c("20261130", 1), c("20261201", 1), c("20261202", 1)], [], "20261126", "20261202").status).toBe("unavailable");
    expect(watchGroup([], stopLossNote({ high: null, low: null }, null))).toBe("caution");
  });

  it("달력상 구간 거래일에 저장 종가가 빠지면 incomplete(보류) — 형성 중과 구분한다", () => {
    const closes = [c("20261130", 100), c("20261202", 95), c("20261203", 96)]; // 12-01 저장 없음
    expect(priceBox(closes, cal, "20261126", "20261203")).toEqual({ status: "incomplete", high: null, low: null, days: 3 });
    // 3거래일 미만 구간에서 빠지면 아직 형성 중
    expect(priceBox([c("20261130", 100)], cal, "20261126", "20261201").status).toBe("forming");
  });

  it("같은 날 발굴일별 종가가 서로 다르면 그날은 빼고 conflicts 로 돌려준다(늦은 행을 믿지 않는다)", () => {
    const rows = [
      { trade_date: "20261201", close: 100 },
      { trade_date: "20261201", close: 99 },
      { trade_date: "20261130", close: 98 },
      { trade_date: "20261130", close: 98 }, // 같은 값 중복은 하나로
      { trade_date: "20261202", close: 0 }, // 종가 없는 행은 버린다
    ];
    expect(closesByDate(rows)).toEqual({ closes: [c("20261130", 98)], conflicts: ["20261201"] });
    // 뺀 날은 박스 구간에서 누락으로 보인다
    const { closes } = closesByDate([...rows, { trade_date: "20261202", close: 97 }]);
    expect(priceBox(closes, cal, "20261126", "20261202").status).toBe("incomplete");
  });

  describe("box_break 경계 — 박스가 전날까지 있고 종가 > 전날까지 박스 상단", () => {
    const base = [c("20261130", 100), c("20261201", 90), c("20261202", 95)]; // 12-02 끝에 박스 100/90
    it("박스가 그날 처음 생기는 날(P+4)은 자기 종가로 돌파하지 않는다", () => {
      expect(firstBoxBreak([c("20261130", 100), c("20261201", 90), c("20261202", 120)], cal, "20261126", "20261202")).toEqual({ status: "none" });
    });
    it("종가가 전날까지 상단과 같으면 아니다", () => {
      expect(firstBoxBreak([...base, c("20261203", 100)], cal, "20261126", "20261203")).toEqual({ status: "none" });
    });
    it("넘으면 break, 기준가는 전날까지 상단", () => {
      expect(firstBoxBreak([...base, c("20261203", 101)], cal, "20261126", "20261203")).toEqual({ status: "break", date: "20261203", close: 101, boxHigh: 100 });
    });
    it("같은 구간에서는 첫 돌파만 — 다음 날 또 넘어도 첫날을 돌려준다", () => {
      const r = firstBoxBreak([...base, c("20261203", 101), c("20261204", 105)], cal, "20261126", "20261204");
      expect(r).toMatchObject({ status: "break", date: "20261203" });
    });
    it("upTo 이후 종가는 보지 않는다(look-ahead 없음)", () => {
      expect(firstBoxBreak([...base, c("20261203", 99), c("20261204", 105)], cal, "20261126", "20261203")).toEqual({ status: "none" });
    });
    it("구간에 빠진 날이 있으면 그 뒤로는 판정하지 않고 held — 상단 100 인 날이 빠져 99 로 잘못 돌파하지 않는다", () => {
      const closes = [c("20261201", 90), c("20261202", 95), c("20261203", 96), c("20261204", 99)]; // 11-30(100) 누락
      expect(firstBoxBreak(closes, cal, "20261126", "20261204")).toEqual({ status: "held", missingDate: "20261130" });
    });
    it("돌파가 누락일보다 앞이면 그 돌파는 확정된다", () => {
      const closes = [...base, c("20261203", 101), c("20261207", 90)]; // 12-04 누락
      expect(firstBoxBreak(closes, cal, "20261126", "20261207")).toMatchObject({ status: "break", date: "20261203" });
    });
    it("달력에 고점일·기준일이 없으면 unavailable", () => {
      expect(firstBoxBreak(base, cal, "20261120", "20261203")).toEqual({ status: "unavailable" });
      expect(firstBoxBreak(base, cal, "20261126", "20261208")).toEqual({ status: "unavailable" });
    });
  });
});

describe("pickLatestEvent (55 리뷰)", () => {
  const ev = (type: string, date: string, rally_id = "B") => ({ type, date, rally_id });
  it("같은 날 사건이 여럿이면 우선순위(rebreak > box_break > rebound > 깊은 선 > 얕은 선)로 하나, 입력 순서와 무관", () => {
    const list = [ev("level_touch_23.6", "20261204"), ev("box_break", "20261204"), ev("rebound", "20261204"), ev("rebreak", "20261204"), ev("level_touch_38.2", "20261203")];
    for (const order of [list, [...list].reverse()]) {
      expect(pickLatestEvent(order, { rallyId: "B", peakDate: "20261120" })).toEqual({ type: "rebreak", date: "20261204" });
    }
    expect(pickLatestEvent([ev("level_touch_23.6", "20261204"), ev("level_touch_38.2", "20261204")], { rallyId: "B", peakDate: "20261120" })?.type).toBe("level_touch_38.2");
  });
  it("고점 갱신일에 갱신 전 구간(A)에 붙은 rebreak·box_break 도 지금 구간(B)의 최근 사건으로 보인다", () => {
    const list = [ev("level_touch_23.6", "20261127", "A"), ev("box_break", "20261201", "A"), ev("rebreak", "20261201", "A"), ev("level_touch_23.6", "20261203", "B")];
    expect(pickLatestEvent(list, { rallyId: "B", peakDate: "20261201" })).toEqual({ type: "level_touch_23.6", date: "20261203" });
    expect(pickLatestEvent(list.slice(0, 3), { rallyId: "B", peakDate: "20261201" })).toEqual({ type: "rebreak", date: "20261201" });
    // 지금 구간 고점일 이전의 다른 구간 사건은 보지 않는다
    expect(pickLatestEvent([ev("level_touch_23.6", "20261127", "A")], { rallyId: "B", peakDate: "20261201" })).toBeNull();
  });
});

describe("watchTags (48)", () => {
  const base = { peakDays: 3, captureDays: 5, closes: [100, 101, 100, 99] };
  it("해당 없음이면 빈 배열(정상 대기)", () => {
    expect(watchTags(base)).toEqual([]);
  });
  it("고점 후 10거래일부터 장기 횡보", () => {
    expect(watchTags({ ...base, peakDays: 9 })).toEqual([]);
    expect(watchTags({ ...base, peakDays: 10 })).toEqual(["long_sideways"]);
  });
  it("마지막 포착 20거래일부터 포착 오래됨", () => {
    expect(watchTags({ ...base, captureDays: 19 })).toEqual([]);
    expect(watchTags({ ...base, captureDays: 20 })).toEqual(["stale_capture"]);
  });
  it("저장일 4개에서 3번 연속 종가 하락이면 하락 지속, 같은 값이나 3개뿐이면 아님", () => {
    expect(watchTags({ ...base, closes: [104, 103, 102, 101] })).toEqual(["falling"]);
    expect(watchTags({ ...base, closes: [999, 104, 103, 102, 101] })).toEqual(["falling"]);
    expect(watchTags({ ...base, closes: [104, 103, 103, 101] })).toEqual([]);
    expect(watchTags({ ...base, closes: [103, 102, 101] })).toEqual([]);
  });
  it("달력에 없어 경과일이 null 이면 그 꼬리표는 붙이지 않는다", () => {
    expect(watchTags({ ...base, peakDays: null, captureDays: null })).toEqual([]);
  });
});

describe("splitWatchGroups (49 → 55)", () => {
  // close 100 기준 boxHigh 로 박스 상단까지 % 를 정한다. boxHigh null = 박스 없음(stopLoss 도 null)
  const it_ = (name: string, tags: any[], wide: boolean, pct: number | null) => ({
    name,
    tags,
    stopLoss: pct === null ? null : { wide },
    boxHigh: pct === null ? null : 100 + pct,
    close: 100,
  });
  it("박스 있음·꼬리표 없음·손절 폭 큼 아님만 대기, 박스 상단까지 % 작은 순. 박스 없으면 주의", () => {
    const { ready, caution } = splitWatchGroups([it_("c", [], false, 5), it_("a", [], false, 1), it_("n", [], false, null), it_("w", [], true, 0)]);
    expect(ready.map((x) => x.name)).toEqual(["a", "c"]);
    expect(caution.map((x) => x.name)).toEqual(["w", "n"]);
  });
  it("주의는 하락 지속 > 장기 횡보 > 포착 오래됨 > 손절 폭 큼 > 박스 형성 중, 같으면 % 작은 순", () => {
    const { caution } = splitWatchGroups([
      it_("forming", [], false, null),
      it_("wide", [], true, 1),
      it_("stale", ["stale_capture"], false, 1),
      it_("side2", ["long_sideways"], false, 9),
      it_("side1", ["long_sideways", "stale_capture"], true, 2),
      it_("fall", ["stale_capture", "falling"], false, 50),
    ]);
    expect(caution.map((x) => x.name)).toEqual(["fall", "side1", "side2", "stale", "wide", "forming"]);
  });
  it("watchGroup: 박스가 없으면(손절 정보 없음) 꼬리표가 없어도 주의", () => {
    expect(watchGroup([], null)).toBe("caution");
    expect(watchGroup([], { wide: false })).toBe("ready");
    expect(watchGroup(["falling"], { wide: false })).toBe("caution");
    expect(watchGroup([], { wide: false }, true)).toBe("caution"); // 오늘 박스 돌파는 대기가 아니다(57)
  });
});

describe("splitWatchGroups 전날 대비 (50)", () => {
  it("주의 묶음에서는 전날 대기였던 종목이 꼬리표 순서보다 먼저", () => {
    const x = (name: string, tags: any[], prevGroup: any) => ({ name, tags, stopLoss: { wide: false }, boxHigh: 101, close: 100, prevGroup });
    const { caution } = splitWatchGroups([x("fall", ["falling"], "caution"), x("moved", ["stale_capture"], "ready"), x("new", ["falling"], null)]);
    expect(caution.map((i) => i.name)).toEqual(["moved", "fall", "new"]);
  });
});

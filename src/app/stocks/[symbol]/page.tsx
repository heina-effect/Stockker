import { DashboardHeader } from "@/components/home/dashboard-header";
import { StockReportHeader } from "@/components/report/stock-report-header";
import { DailyCandlestickChartCard } from "@/components/report/daily-candlestick-chart-card";
import { SentimentScoreCard } from "@/components/report/sentiment-score-card";
import { BuyPricePlanCard } from "@/components/report/buy-price-plan-card";
import { IssueTimelineCard } from "@/components/report/issue-timeline-card";
import { RelatedStocksCard } from "@/components/report/related-stocks-card";
import { SourceListCard } from "@/components/report/source-list-card";
import { AnalystOpinionCard } from "@/components/report/analyst-opinion-card";
import { isUnsupportedStockSymbol } from "@/lib/stocks/listing-status";
import { getServerStockName } from "@/lib/stocks/search-master";
import { notFound } from "next/navigation";
import type { Metadata } from "next";

interface ReportPageProps {
  params: Promise<{ symbol: string }>;
}

export async function generateMetadata({ params }: ReportPageProps): Promise<Metadata> {
  const symbol = (await params).symbol;
  const name = getServerStockName(symbol);
  return { title: name === symbol ? `${symbol} 리포트` : `${name}(${symbol}) 리포트` };
}

export default async function StockReportPage({ params }: ReportPageProps) {
  const symbol = (await params).symbol;
  if (isUnsupportedStockSymbol(symbol)) notFound();
  const initialStockName = getServerStockName(symbol);

  return (
    <div className="min-h-screen bg-background text-foreground">
      <DashboardHeader />
      
      <main className="container mx-auto px-4 lg:px-8 py-8 md:py-12 max-w-7xl">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Main Column: Report Detail */}
          <div className="lg:col-span-8 flex flex-col gap-6">
            <StockReportHeader symbol={symbol} initialName={initialStockName} />
            <SentimentScoreCard symbol={symbol} />
            <DailyCandlestickChartCard symbol={symbol} />
            <IssueTimelineCard symbol={symbol} />
          </div>

          {/* Side Column: Market Context & Personal Tool */}
          <div className="lg:col-span-4 flex flex-col gap-6">
            <AnalystOpinionCard symbol={symbol} />
            <BuyPricePlanCard symbol={symbol} />
            <RelatedStocksCard symbol={symbol} />
            <SourceListCard symbol={symbol} />
          </div>
        </div>
      </main>
      
      <footer className="py-8 mt-12 text-center text-xs text-slate-400 dark:text-zinc-500">
        <p>&copy; 2026 Stockker Project - AI Research Edition</p>
      </footer>
    </div>
  );
}

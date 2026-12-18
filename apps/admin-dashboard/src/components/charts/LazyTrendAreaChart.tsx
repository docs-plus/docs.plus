import dynamic from 'next/dynamic'
import type { ComponentProps } from 'react'

import { ChartErrorBoundary } from '@/components/ui/ChartErrorBoundary'

import type { TrendAreaChart as TrendAreaChartComponent } from './TrendAreaChart'

const DynamicChart = dynamic(() => import('./TrendAreaChart').then((m) => m.TrendAreaChart), {
  ssr: false,
  loading: () => <div className="skeleton rounded-field h-full w-full" />
}) as typeof TrendAreaChartComponent

export function LazyTrendAreaChart<T extends object>(
  props: ComponentProps<typeof TrendAreaChartComponent<T>>
) {
  return (
    <ChartErrorBoundary fallbackHeight={props.height}>
      <div style={{ height: props.height ?? 300 }}>
        <DynamicChart {...props} />
      </div>
    </ChartErrorBoundary>
  )
}

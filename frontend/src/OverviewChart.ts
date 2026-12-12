// Loaded only by an administrator who opens the overview in chart mode.
import { init, use, graphic } from 'echarts/core'
import { LineChart } from 'echarts/charts'
import { GridComponent, TooltipComponent } from 'echarts/components'
import { SVGRenderer } from 'echarts/renderers'
import { metrics, formatMetric, type Metric, type Day } from './overviewData'

use([LineChart, GridComponent, TooltipComponent, SVGRenderer])

export function drawChart(
  node: HTMLDivElement,
  rows: Day[],
  metric: Metric,
  night: boolean,
  open: (day: string) => void,
) {
  const chart = init(node, undefined, { renderer: 'svg' })
  const info = metrics[metric]
  const color = night ? info.dark : info.color
  const scale = info.unit === '元' ? 100 : 1
  const muted = night ? '#a8bbc7' : '#657986'
  const line = night ? '#314351' : '#e5edf2'
  const values = rows.map((item) => item[metric] / scale)
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  const font = getComputedStyle(node).fontFamily
  function plot() {
    const narrow = node.clientWidth < 450
    const every = Math.max(
      1,
      Math.ceil(rows.length / Math.max(2, Math.floor(node.clientWidth / (narrow ? 54 : 70)))),
    )
    chart.setOption({
      animation: !reduceMotion,
      animationDuration: 340,
      animationEasing: 'cubicOut',
      textStyle: { fontFamily: font },
      grid: { top: 20, left: 5, right: 20, bottom: 6, containLabel: true },
      tooltip: {
        trigger: 'axis',
        confine: true,
        renderMode: 'richText',
        backgroundColor: night ? '#19242f' : '#fff',
        borderColor: line,
        padding: 12,
        textStyle: { fontSize: 13, color: night ? '#ebf8ff' : '#203849' },
        axisPointer: { type: 'line', lineStyle: { color, type: 'dashed' } },
        formatter: (points: { dataIndex: number }[]) => {
          const item = rows[points[0]?.dataIndex]
          return item
            ? item.date +
                '\n' +
                info.name +
                '   ' +
                formatMetric(metric, item[metric]) +
                (scale === 1 ? info.unit : '')
            : ''
        },
      },
      xAxis: {
        type: 'category',
        boundaryGap: rows.length === 1,
        data: rows.map((r) => r.date),
        axisLine: { lineStyle: { color: line } },
        axisTick: { show: false },
        axisLabel: {
          hideOverlap: true,
          showMinLabel: true,
          showMaxLabel: true,
          interval: every - 1,
          fontSize: 12,
          color: muted,
          margin: 14,
          formatter: (s: string) => s.slice(5).replace('-', '/'),
        },
      },
      yAxis: {
        type: 'value',
        min: 0,
        splitNumber: 4,
        minInterval: scale === 1 ? 1 : 0.01,
        max: values.every((v) => v === 0) ? 4 : undefined,
        splitLine: { lineStyle: { type: 'dashed', color: line } },
        axisLabel: {
          fontSize: 12,
          color: muted,
          margin: 12,
          formatter: (v: number) =>
            v >= 10000
              ? Number((v / 10000).toFixed(2)) + '万'
              : v.toLocaleString('zh-CN', { maximumFractionDigits: 2 }),
        },
      },
      series: [
        {
          type: 'line',
          name: info.name,
          data: values,
          smooth: 0.22,
          smoothMonotone: 'x',
          showSymbol: rows.length <= 14,
          symbol: 'circle',
          symbolSize: rows.length === 1 ? 12 : 7,
          itemStyle: { color: night ? '#172632' : '#fff', borderWidth: 2, borderColor: color },
          lineStyle: { width: 3, color },
          emphasis: { scale: 1.6 },
          areaStyle: {
            color: new graphic.LinearGradient(0, 0, 0, 1, [
              { offset: 0, color: color + '45' },
              { offset: 1, color: color + '03' },
            ]),
          },
        },
      ],
    })
  }
  const activate = (e: { offsetX: number; offsetY: number }) => {
    const pixel = [e.offsetX, e.offsetY]
    if (!chart.containPixel({ gridIndex: 0 }, pixel)) return
    const i = Math.round(chart.convertFromPixel({ seriesIndex: 0 }, pixel)[0])
    if (rows[i]) open(rows[i].date)
  }
  let width = node.clientWidth
  const ro = new ResizeObserver(() => {
    if (!node.clientWidth || chart.isDisposed()) return
    chart.resize()
    if (width !== node.clientWidth) {
      width = node.clientWidth
      plot()
    }
  })
  try {
    plot()
    chart.getZr().on('click', activate)
    ro.observe(node)
  } catch (error) {
    chart.dispose()
    ro.disconnect()
    throw error
  }
  return () => {
    ro.disconnect()
    chart.dispose()
  }
}

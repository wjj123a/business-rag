import { useState } from 'react'
import { Alert, App, Button, Checkbox, Input, InputNumber, Select } from 'antd'
import { CaretRightOutlined } from '@ant-design/icons'
import { label, promptName, running, type Controls, type Run } from './evalTypes'

export function Launch({
  data,
  busy,
  save,
  started,
  open,
}: { started: (run: Run) => void; open: (tab: string) => void } & Controls) {
  const { modal } = App.useApp()
  const cap = data.capabilities
  const [name, setName] = useState(''),
    [k, setK] = useState<number | null>(3),
    [weight, setWeight] = useState<number | null>(cap.dense_available ? 0.5 : 0)
  const [projection, project] = useState<number | null>(0),
    [rerank, rank] = useState(false),
    [cloud, send] = useState(false)
  const [prompt, choose] = useState(''),
    [subset, pick] = useState<string[] | null>(null)
  const enabled = data.cases.filter((c) => c.enabled)
  const ids = enabled.filter((c) => !subset || subset.includes(c.id)).map((c) => c.id)
  const active = data.runs.some(running)
  const paidRank = rerank && cap.rerank_mode === 'remote'
  const invalid =
    !ids.length ||
    k == null ||
    weight == null ||
    (weight > 0 && projection == null) ||
    (cloud && ids.length > 5)
  function launch() {
    const config = {
      name: name.trim() || (cloud ? '云端生成' : weight ? '混合检索' : '词法检索') + ' · K=' + k,
      k,
      dense_weight: weight,
      projection: weight ? projection : 0,
      rerank,
      cloud,
      prompt_id: prompt || data.active_id,
      case_ids: ids,
    }
    const request = () => save<Run>('/runs', 'POST', config, '已提交评测，可稍后回来查看', started)
    if (cloud || paidRank)
      modal.confirm({
        title: '确认调用外部服务？',
        content:
          '本次选择 ' +
          ids.length +
          ' 题，将根据题型使用' +
          [cloud ? '云端生成模型' : '', paidRank ? '远程重排' : ''].filter(Boolean).join('和') +
          '。服务商可能收费。请确认题目、提示词和模拟资料可以外发。',
        okText: '确认并评测',
        cancelText: '返回检查',
        onOk: request,
      })
    else void request()
  }
  return (
    <section className="panel ev-form">
      <div className="ev-between">
        <h2>新建实验</h2>
        <Button type="link" size="small" onClick={() => open('cases')}>
          管理题集
        </Button>
      </div>
      <p>在固定演示语料上运行。调整检索参数只影响本次实验，线上配置保持不变。</p>
      <label>
        实验名称
        <Input
          aria-label="实验名称"
          maxLength={60}
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="留空自动命名"
        />
      </label>
      <div>
        <div className="ev-between">
          <b>测试题目 · {ids.length} 题</b>
          <div>
            <Button type="link" size="small" onClick={() => pick(null)}>
              全部启用题
            </Button>
            <Button type="link" size="small" onClick={() => pick([])}>
              清空选择
            </Button>
          </div>
        </div>
        <Select
          mode="multiple"
          maxTagCount={1}
          maxTagTextLength={10}
          maxTagPlaceholder={(others) => '另 ' + others.length + ' 题'}
          aria-label="选择测试题目"
          placeholder="请选择测试题目"
          optionFilterProp="label"
          value={ids}
          onChange={(v) => pick(v)}
          options={enabled.map((c) => ({ value: c.id, label: label(c.kind) + ' · ' + c.question }))}
        />
        <small>对照实验需使用相同题目。可清空后搜索并逐题选择。</small>
      </div>
      <div className="ev-pair">
        <label>
          召回数量 K
          <InputNumber
            aria-label="召回数量 K"
            min={1}
            max={5}
            precision={0}
            value={k}
            onChange={setK}
          />
        </label>
        <label>
          稠密权重
          <InputNumber
            aria-label="稠密权重"
            disabled={!cap.dense_available}
            min={0}
            max={1}
            step={0.1}
            precision={2}
            value={weight}
            onChange={setWeight}
          />
        </label>
      </div>
      {cap.dense_available ? (
        <>
          <label>
            投影维度
            <InputNumber
              aria-label="投影维度"
              min={0}
              max={Math.max(0, cap.dimension - 1)}
              precision={0}
              disabled={!weight}
              value={weight ? projection : 0}
              onChange={project}
            />
          </label>
          <small>
            权重 0 只用词法检索。投影填 0 保留原始 {cap.dimension} 维，可填更小维度做对照。
          </small>
        </>
      ) : (
        <small>当前没有可用的向量模型，只能运行词法检索。</small>
      )}
      <Checkbox
        checked={rerank}
        disabled={!cap.rerank_available}
        onChange={(e) => rank(e.target.checked)}
      >
        启用{cap.rerank_mode === 'remote' ? '远程' : cap.rerank_mode === 'local' ? '本地' : ''}重排
        {!cap.rerank_available ? '（未配置）' : ''}
      </Checkbox>
      <Checkbox
        checked={cloud}
        disabled={!cap.cloud_available}
        onChange={(e) => send(e.target.checked)}
      >
        调用云端生成{!cap.cloud_available ? '（未配置）' : ''}
      </Checkbox>
      {cloud ? (
        <>
          <div className="ev-between">
            <b>提示词版本</b>
            <Button size="small" type="link" onClick={() => open('prompts')}>
              管理版本
            </Button>
          </div>
          <Select
            aria-label="评测提示词版本"
            value={prompt}
            onChange={choose}
            options={[
              { value: '', label: '跟随线上版本' },
              ...data.prompts.map((p) => ({
                value: p.id,
                label: promptName(p) + ' · ' + (p.stable_prefix ? '稳定前缀' : '常规前缀'),
              })),
            ]}
          />
          <small>生成仅用于适用题型。每次最多 5 题，每店每小时最多 15 题。</small>
        </>
      ) : (
        <small>关闭云端生成时，主要验证召回和确定性规则。切换提示词不会改变离线结果。</small>
      )}
      {(cloud || paidRank) && (
        <Alert showIcon type="warning" message="外部服务可能收费，请仅使用可公开的模拟内容。" />
      )}
      {cloud && ids.length > 5 && <Alert type="warning" message="请将本次题目减少至 5 道以内。" />}
      <Button
        size="large"
        type="primary"
        icon={<CaretRightOutlined aria-hidden />}
        disabled={busy || active || invalid}
        onClick={launch}
      >
        {active ? '等待当前实验结束' : '开始评测'}
      </Button>
    </section>
  )
}

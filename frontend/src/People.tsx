import { useState, useEffect, useCallback } from 'react'
import {
  Avatar,
  App,
  Button,
  Form,
  Input,
  Modal,
  Popconfirm,
  Select,
  Space,
  Table,
  Tag,
  Alert,
} from 'antd'
import { UserAddOutlined, TeamOutlined } from '@ant-design/icons'
import { api, messageOf, roleNames, type KB, type User, type Member, type Role } from './api'
const roles = Object.entries(roleNames).map(([value, label]) => ({ value, label }))
export function Accounts() {
  const { message } = App.useApp()
  const [rows, setRows] = useState<User[]>([]),
    [open, setOpen] = useState(false),
    [pending, setPending] = useState(false)
  const [form] = Form.useForm()
  const load = useCallback(
    () =>
      api<User[]>('users')
        .then(setRows)
        .catch((e) => message.error(messageOf(e))),
    [message],
  )
  useEffect(() => {
    void load()
  }, [load])
  async function add(v: { username: string; password: string }) {
    setPending(true)
    try {
      await api('users', 'POST', v)
      message.success('已创建账户。请到知识库的成员权限页添加该用户。')
      form.resetFields()
      setOpen(false)
      await load()
    } catch (e) {
      message.error(messageOf(e))
    } finally {
      setPending(false)
    }
  }
  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>账户管理</h1>
          <p>为当前工作空间创建普通成员账号，再按知识库分配访问权限。</p>
        </div>
        <Button type="primary" icon={<UserAddOutlined />} onClick={() => setOpen(true)}>
          新建账户
        </Button>
      </div>
      <div className="panel members-panel">
        <Table
          rowKey="id"
          dataSource={rows}
          columns={[
            {
              title: '用户名',
              dataIndex: 'username',
              render: (name: string) => (
                <span className="member-name">
                  <Avatar>{name.slice(0, 1).toUpperCase()}</Avatar>
                  {name}
                </span>
              ),
            },
            {
              title: '账户类型',
              render: (_, r) => (
                <Tag color={r.is_admin ? 'cyan' : 'default'}>
                  {r.is_admin ? '工作空间管理员' : '普通成员'}
                </Tag>
              ),
            },
          ]}
        />
      </div>
      <Modal
        open={open}
        title="新建账户"
        confirmLoading={pending}
        onOk={() => form.submit()}
        onCancel={() => {
          setOpen(false)
          form.resetFields()
        }}
        okText="创建"
      >
        <Form form={form} layout="vertical" onFinish={add}>
          <Form.Item name="username" label="用户名" rules={[{ required: true, whitespace: true }]}>
            <Input autoComplete="off" />
          </Form.Item>
          <Form.Item
            name="password"
            label="初始密码"
            rules={[{ required: true, min: 12, max: 256, message: '请输入 12 至 256 个字符' }]}
          >
            <Input.Password autoComplete="new-password" />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  )
}
export function Members({ kb, user }: { kb: KB; user: User }) {
  const { message } = App.useApp()
  const [members, setMembers] = useState<Member[]>([]),
    [users, setUsers] = useState<User[]>([]),
    [target, setTarget] = useState<string>(),
    [role, setRole] = useState<Role>('viewer')
  const path = 'kbs/' + kb.id + '/members'
  const fail = useCallback(
    (e: unknown) => {
      message.error(messageOf(e))
    },
    [message],
  )
  const load = useCallback(() => api<Member[]>(path).then(setMembers).catch(fail), [path, fail])
  useEffect(() => {
    void load()
    if (user.is_admin) api<User[]>('users').then(setUsers).catch(fail)
  }, [load, user, fail])
  async function update(id: string, role?: Role) {
    try {
      if (role) await api(path, 'PUT', { user_id: id, role })
      else await api(path + '/' + id, 'DELETE')
      setTarget(undefined)
      await load()
      message.success('成员权限已更新')
    } catch (e) {
      fail(e)
    }
  }
  return (
    <>
      <Alert
        type="info"
        showIcon
        message="只读成员可以问答和查看已发布资料。编辑者可以上传和复核，知识库管理员还可以发布版本。工作空间管理员负责分配权限。"
      />
      {user.is_admin && (
        <Space wrap style={{ margin: '20px 0' }}>
          <Select
            style={{ width: 200 }}
            placeholder="选择用户"
            showSearch
            optionFilterProp="label"
            value={target}
            onChange={setTarget}
            options={users
              .filter((u) => !u.is_admin && !members.some((m) => m.user_id === u.id))
              .map((u) => ({ label: u.username, value: u.id }))}
          />
          <Select options={roles} value={role} onChange={setRole} />
          <Button
            type="primary"
            icon={<TeamOutlined />}
            disabled={!target}
            onClick={() => target && update(target, role)}
          >
            添加成员
          </Button>
        </Space>
      )}
      <Table
        rowKey="user_id"
        dataSource={members}
        scroll={{ x: 440 }}
        columns={[
          { title: '用户名', dataIndex: 'username' },
          {
            title: '权限',
            render: (_, m) => (
              <Select
                disabled={!user.is_admin || m.user_id === user.id}
                aria-label={m.username + ' 的权限'}
                value={m.role}
                options={roles}
                onChange={(r) => update(m.user_id, r)}
              />
            ),
          },
          {
            title: '操作',
            render: (_, m) =>
              m.user_id !== user.id ? (
                user.is_admin ? (
                  <Popconfirm
                    title="移除此用户的知识库访问权限？"
                    onConfirm={() => update(m.user_id)}
                  >
                    <Button type="link" danger>
                      移除
                    </Button>
                  </Popconfirm>
                ) : null
              ) : (
                <Tag>当前用户</Tag>
              ),
          },
        ]}
      />
    </>
  )
}

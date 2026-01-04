/**
 * 任务系统 HTML 模板工具
 * 提供统一的图形化渲染函数
 */

import { resolve } from 'path'
import { promises as fs } from 'fs'

// 模板缓存
const templateCache: Map<string, string> = new Map()

/**
 * 加载模板文件
 */
async function loadTemplate(name: string): Promise<string> {
  if (templateCache.has(name)) {
    return templateCache.get(name)!
  }
  
  const templatePath = resolve(__dirname, 'templates', `${name}.html`)
  const content = await fs.readFile(templatePath, 'utf-8')
  templateCache.set(name, content)
  return content
}

/**
 * 渲染模板
 */
function renderTemplate(template: string, data: any): string {
  return template.replace('{{DATA}}', JSON.stringify(data))
}

// ==================== 任务列表 ====================

export interface TaskListItem {
  id: number
  title: string
  statusClass: 'active' | 'ended' | 'draft'
  statusText: string
  reward: string
  acceptCount: number
  maxAccept: number
  completeCount: number
}

export interface TaskListData {
  tasks: TaskListItem[]
  page: number
  totalPages: number
}

export async function renderTaskList(data: TaskListData): Promise<string> {
  const template = await loadTemplate('task-list')
  return renderTemplate(template, data)
}

// ==================== 任务详情 ====================

export interface TaskDetailData {
  task: {
    id: number
    title: string
    description: string
    publisher: string
    publishTime: string
    statusClass: 'active' | 'ended'
    statusText: string
    reward: string
    rewardAmount: number
    acceptCount: number
    maxAccept: number
    completeCount: number
    maxComplete: number
    conditionType: string
    conditionDesc: string
    endTime: string | null
  }
  userProgress: {
    status: string
    statusText: string
    current: number
    target: number
    percent: number
  } | null
}

export async function renderTaskDetail(data: TaskDetailData): Promise<string> {
  const template = await loadTemplate('task-detail')
  return renderTemplate(template, data)
}

// ==================== 发布指南 ====================

export interface PublishGuideExample {
  title: string
  command: string
  fee: number
}

export interface PublishGuideData {
  currency: string
  baseFee: number
  feeRate: number
  customRewardFee: number
  minFee: number
  examples: PublishGuideExample[]
}

export async function renderPublishGuide(data: PublishGuideData): Promise<string> {
  const template = await loadTemplate('publish-guide')
  return renderTemplate(template, data)
}

// ==================== 审核面板 ====================

export interface ReviewTaskItem {
  id: number
  title: string
  description: string
  publisher: string
  reward: string
  paidFee: number
  serviceFee: number
  submitTime: string
  currency: string
}

export interface ReviewPanelData {
  tasks: ReviewTaskItem[]
}

export async function renderReviewPanel(data: ReviewPanelData): Promise<string> {
  const template = await loadTemplate('review-panel')
  return renderTemplate(template, data)
}

// ==================== 辅助函数 ====================

/**
 * 格式化任务状态
 */
export function formatTaskStatus(status: string): { class: string; text: string } {
  const statusMap: Record<string, { class: string; text: string }> = {
    active: { class: 'active', text: '进行中' },
    ended: { class: 'ended', text: '已结束' },
    draft: { class: 'pending', text: '草稿' },
  }
  return statusMap[status] || { class: 'pending', text: status }
}

/**
 * 格式化审核状态
 */
export function formatReviewStatus(status: string): { class: string; text: string } {
  const statusMap: Record<string, { class: string; text: string }> = {
    pending: { class: 'pending', text: '待审核' },
    approved: { class: 'approved', text: '已通过' },
    rejected: { class: 'rejected', text: '已拒绝' },
    modified: { class: 'modified', text: '待确认' },
  }
  return statusMap[status] || { class: 'pending', text: status }
}

/**
 * 格式化进度状态
 */
export function formatProgressStatus(status: string): { class: string; text: string } {
  const statusMap: Record<string, { class: string; text: string }> = {
    accepted: { class: 'accepted', text: '进行中' },
    completed: { class: 'completed', text: '已完成' },
    rewarded: { class: 'rewarded', text: '已领奖' },
    abandoned: { class: 'abandoned', text: '已放弃' },
  }
  return statusMap[status] || { class: 'accepted', text: status }
}

/**
 * 获取完成条件描述
 */
export function getConditionDesc(type: string, paramsJson?: string): string {
  const params = paramsJson ? JSON.parse(paramsJson) : {}
  const conditionMap: Record<string, string> = {
    manual: '需管理员手动确认完成',
    count: `累计完成 ${params.target || 1} 次`,
    keyword: `发送关键词：${params.keyword || ''}`,
    custom: params.description || '自定义条件',
  }
  return conditionMap[type] || '自动完成'
}

/**
 * 格式化结束条件
 */
export function formatEndCondition(type: string, params?: any): string {
  const endMap: Record<string, string> = {
    time: '按时间',
    acceptCount: `接取满 ${params?.count || 0} 人`,
    completeCount: `完成满 ${params?.count || 0} 人`,
    manual: '手动结束',
    never: '永不结束',
  }
  return endMap[type] || type
}

/**
 * 格式化奖励显示
 */
export function formatReward(amount: number, currency: string, customReward?: string): string {
  if (amount > 0) {
    return `${amount} ${currency}`
  }
  return customReward || '自定义奖励'
}

/**
 * 格式化日期时间
 */
export function formatDate(date: Date | string | null): string {
  if (!date) return ''
  const d = typeof date === 'string' ? new Date(date) : date
  return d.toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit'
  })
}

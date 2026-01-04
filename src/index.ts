import { Context, Schema, Logger, h, Time } from 'koishi'
import {} from 'koishi-plugin-monetary'
import {} from 'koishi-plugin-puppeteer'
import * as templates from './templates'

export const name = 'monetary-mission'

// 依赖注入
export const inject = {
  required: ['database'],
  optional: ['monetary', 'puppeteer']
}

const logger = new Logger('mission')

// ==================== 数据库模型声明 ====================

declare module 'koishi' {
  interface Tables {
    mission_task: MissionTask           // 任务表
    mission_progress: MissionProgress   // 用户任务进度表
    mission_pending: MissionPending     // 待审核任务表
  }
}

/** 任务状态 */
export type TaskStatus = 'active' | 'ended' | 'draft'
/** 审核状态 */
export type ReviewStatus = 'pending' | 'approved' | 'rejected' | 'modified'
/** 任务完成条件类型 */
export type ConditionType = 'manual' | 'count' | 'keyword' | 'custom'
/** 任务结束条件类型 */
export type EndConditionType = 'time' | 'acceptCount' | 'completeCount' | 'manual' | 'never'

/** 任务表结构 */
export interface MissionTask {
  id: number
  /** 任务标题 */
  title: string
  /** 任务描述 */
  description: string
  /** 发布者用户ID */
  publisherId: string
  /** 发布者uid（用于货币操作）*/
  publisherUid: number
  /** 是否为管理员发布 */
  isAdminTask: boolean
  /** 任务状态 */
  status: TaskStatus
  /** 货币奖励数额（0表示自定义奖励）*/
  rewardAmount: number
  /** 货币类型 */
  rewardCurrency: string
  /** 自定义奖励描述 */
  customReward: string
  /** 完成条件类型 */
  conditionType: ConditionType
  /** 完成条件参数（JSON字符串）*/
  conditionParams: string
  /** 任务结束条件类型 */
  endConditionType: EndConditionType
  /** 结束条件参数（JSON字符串）*/
  endConditionParams: string
  /** 最大接取人数（0=无限）*/
  maxAcceptCount: number
  /** 当前已接取人数 */
  currentAcceptCount: number
  /** 当前已完成人数 */
  currentCompleteCount: number
  /** 发布时间 */
  publishTime: Date
  /** 结束时间（可选）*/
  endTime: Date | null
  /** 创建时间 */
  createdAt: Date
}

/** 用户任务进度表 */
export interface MissionProgress {
  id: number
  /** 任务ID */
  taskId: number
  /** 用户ID */
  userId: string
  /** 用户uid */
  uid: number
  /** 进度状态：accepted=已接取, completed=已完成, rewarded=已发放奖励, abandoned=已放弃 */
  status: 'accepted' | 'completed' | 'rewarded' | 'abandoned'
  /** 进度数据（JSON字符串，用于count等类型）*/
  progressData: string
  /** 接取时间 */
  acceptTime: Date
  /** 完成时间 */
  completeTime: Date | null
}

/** 待审核任务表 */
export interface MissionPending {
  id: number
  /** 发布者用户ID */
  publisherId: string
  /** 发布者uid */
  publisherUid: number
  /** 任务标题 */
  title: string
  /** 任务描述 */
  description: string
  /** 货币奖励数额 */
  rewardAmount: number
  /** 货币类型 */
  rewardCurrency: string
  /** 自定义奖励描述 */
  customReward: string
  /** 完成条件类型 */
  conditionType: ConditionType
  /** 完成条件参数 */
  conditionParams: string
  /** 结束条件类型 */
  endConditionType: EndConditionType
  /** 结束条件参数 */
  endConditionParams: string
  /** 最大接取人数 */
  maxAcceptCount: number
  /** 用户支付的发布费用（押金+手续费）*/
  paidFee: number
  /** 计算出的手续费 */
  serviceFee: number
  /** 审核状态 */
  reviewStatus: ReviewStatus
  /** 审核备注 */
  reviewNote: string
  /** 管理员修改后的手续费（如有修改）*/
  modifiedFee: number | null
  /** 是否等待用户确认修改 */
  awaitingConfirm: boolean
  /** 提交时间 */
  submitTime: Date
  /** 审核时间 */
  reviewTime: Date | null
}

// ==================== 配置定义 ====================

export interface Config {
  /** 默认货币 */
  currency: string
  /** 用户发布任务的基础手续费 */
  baseServiceFee: number
  /** 货币奖励的手续费比例（百分比）*/
  rewardFeeRate: number
  /** 自定义奖励的固定手续费 */
  customRewardFee: number
  /** 任务发布押金比例（用于保证奖励发放）*/
  depositRate: number
  /** 是否允许用户发布任务 */
  allowUserPublish: boolean
  /** 管理员发布任务是否免费 */
  adminFreePublish: boolean
  /** 任务列表每页显示数量 */
  pageSize: number
  /** 是否启用图形化输出 */
  enableGraphics: boolean
}

export const Config: Schema<Config> = Schema.intersect([
  Schema.object({
    currency: Schema.string().default('信用点').description('默认货币单位名称'),
    allowUserPublish: Schema.boolean().default(true).description('是否允许普通用户发布任务'),
    adminFreePublish: Schema.boolean().default(true).description('管理员发布任务是否免费'),
  }).description('基础设置'),

  Schema.object({
    baseServiceFee: Schema.number().min(0).default(100).description('用户发布任务的基础手续费'),
    rewardFeeRate: Schema.number().min(0).max(100).default(20).description('货币奖励的手续费比例（%）'),
    customRewardFee: Schema.number().min(0).default(500).description('自定义奖励任务的固定手续费'),
    depositRate: Schema.number().min(0).max(100).default(100).description('任务奖励押金比例（%）- 用户需预付的奖励金额比例'),
  }).description('费用设置'),

  Schema.object({
    pageSize: Schema.number().min(1).max(50).default(10).description('任务列表每页显示数量'),
    enableGraphics: Schema.boolean().default(true).description('启用图形化输出（需要 puppeteer 服务）'),
  }).description('显示设置'),
])

// ==================== 核心实现 ====================

export function apply(ctx: Context, config: Config) {
  // 1. 初始化数据库模型
  ctx.model.extend('mission_task', {
    id: 'unsigned',
    title: 'string',
    description: 'text',
    publisherId: 'string',
    publisherUid: 'unsigned',
    isAdminTask: 'boolean',
    status: 'string',
    rewardAmount: 'double',
    rewardCurrency: 'string',
    customReward: 'text',
    conditionType: 'string',
    conditionParams: 'text',
    endConditionType: 'string',
    endConditionParams: 'text',
    maxAcceptCount: 'unsigned',
    currentAcceptCount: 'unsigned',
    currentCompleteCount: 'unsigned',
    publishTime: 'timestamp',
    endTime: 'timestamp',
    createdAt: 'timestamp',
  }, { autoInc: true })

  ctx.model.extend('mission_progress', {
    id: 'unsigned',
    taskId: 'unsigned',
    userId: 'string',
    uid: 'unsigned',
    status: 'string',
    progressData: 'text',
    acceptTime: 'timestamp',
    completeTime: 'timestamp',
  }, { autoInc: true })

  ctx.model.extend('mission_pending', {
    id: 'unsigned',
    publisherId: 'string',
    publisherUid: 'unsigned',
    title: 'string',
    description: 'text',
    rewardAmount: 'double',
    rewardCurrency: 'string',
    customReward: 'text',
    conditionType: 'string',
    conditionParams: 'text',
    endConditionType: 'string',
    endConditionParams: 'text',
    maxAcceptCount: 'unsigned',
    paidFee: 'double',
    serviceFee: 'double',
    reviewStatus: 'string',
    reviewNote: 'text',
    modifiedFee: 'double',
    awaitingConfirm: 'boolean',
    submitTime: 'timestamp',
    reviewTime: 'timestamp',
  }, { autoInc: true })

  // ==================== 辅助函数 ====================

  /**
   * 获取现金余额（从monetary表查询）
   * monetary 表结构：{ uid: number, currency: string, value: number }
   */
  async function getCashBalance(uid: number, currency: string): Promise<number> {
    if (!uid || typeof uid !== 'number' || Number.isNaN(uid)) {
      logger.warn(`getCashBalance: 无效的uid: ${uid}`)
      return 0
    }

    try {
      // @ts-ignore - monetary 表由 koishi-plugin-monetary 插件定义
      const records = await ctx.database.get('monetary', { uid, currency })
      logger.debug(`getCashBalance: uid=${uid}, currency=${currency}, records=${JSON.stringify(records)}`)
      
      if (records && records.length > 0) {
        const value = Number(records[0].value || 0)
        return Number.isNaN(value) ? 0 : value
      }
      return 0
    } catch (err) {
      logger.error(`getCashBalance 失败: uid=${uid}, currency=${currency}`, err)
      return 0
    }
  }

  /**
   * 修改现金余额
   */
  async function changeCashBalance(uid: number, currency: string, delta: number): Promise<boolean> {
    if (!uid || typeof uid !== 'number' || Number.isNaN(uid)) {
      logger.warn(`changeCashBalance: 无效的uid: ${uid}`)
      return false
    }

    try {
      // @ts-ignore
      const records = await ctx.database.get('monetary', { uid, currency })
      
      if (!records || records.length === 0) {
        // 记录不存在，尝试创建
        if (delta < 0) {
          logger.warn(`changeCashBalance: 无法扣款，记录不存在 uid=${uid}`)
          return false
        }
        try {
          // @ts-ignore
          await ctx.database.create('monetary', { uid, currency, value: delta })
          logger.info(`changeCashBalance: 创建新记录 uid=${uid}, currency=${currency}, value=${delta}`)
          return true
        } catch (createErr) {
          logger.error(`changeCashBalance 创建记录失败:`, createErr)
          return false
        }
      }

      const current = Number(records[0].value || 0)
      // 保留两位小数，避免浮点数精度丢失
      const newValue = Number((current + delta).toFixed(2))
      
      if (newValue < 0) {
        logger.warn(`changeCashBalance: 余额不足 current=${current}, delta=${delta}`)
        return false
      }

      // @ts-ignore
      await ctx.database.set('monetary', { uid, currency }, { value: newValue })
      logger.debug(`changeCashBalance: uid=${uid}, currency=${currency}, ${current} -> ${newValue}`)
      return true
    } catch (err) {
      logger.error(`changeCashBalance 失败: uid=${uid}, currency=${currency}, delta=${delta}`, err)
      return false
    }
  }

  /** 计算用户发布任务的手续费 */
  function calculateServiceFee(rewardAmount: number, isCustomReward: boolean): number {
    if (isCustomReward) {
      return config.baseServiceFee + config.customRewardFee
    }
    // 货币奖励：基础费 + 奖励额 * 比例
    return config.baseServiceFee + rewardAmount * (config.rewardFeeRate / 100)
  }

  /** 计算用户需要预付的总费用（手续费 + 押金）*/
  function calculateTotalFee(rewardAmount: number, isCustomReward: boolean, maxAccept: number): number {
    const serviceFee = calculateServiceFee(rewardAmount, isCustomReward)
    if (isCustomReward) {
      return serviceFee // 自定义奖励不需要押金
    }
    // 押金 = 奖励金额 * 最大人数 * 押金比例
    const deposit = rewardAmount * maxAccept * (config.depositRate / 100)
    return serviceFee + deposit
  }

  /** 检查任务是否应该结束 */
  async function checkTaskEnd(task: MissionTask): Promise<boolean> {
    if (task.status !== 'active') return false

    const params = JSON.parse(task.endConditionParams || '{}')
    let shouldEnd = false

    switch (task.endConditionType) {
      case 'time':
        if (task.endTime && new Date() >= task.endTime) {
          shouldEnd = true
        }
        break
      case 'acceptCount':
        if (params.count && task.currentAcceptCount >= params.count) {
          shouldEnd = true
        }
        break
      case 'completeCount':
        if (params.count && task.currentCompleteCount >= params.count) {
          shouldEnd = true
        }
        break
      case 'manual':
      case 'never':
        // 手动结束或永不结束
        break
    }

    if (shouldEnd) {
      await ctx.database.set('mission_task', { id: task.id }, { status: 'ended' })
      return true
    }
    return false
  }

  /** 发放任务奖励 */
  async function grantReward(task: MissionTask, uid: number): Promise<{ success: boolean; message: string }> {
    if (task.rewardAmount > 0) {
      const success = await changeCashBalance(uid, task.rewardCurrency, task.rewardAmount)
      if (!success) {
        return { success: false, message: '奖励发放失败，请联系管理员' }
      }
      return { success: true, message: `获得 ${task.rewardAmount} ${task.rewardCurrency}` }
    } else {
      return { success: true, message: `自定义奖励：${task.customReward}（请联系任务发布者领取）` }
    }
  }

  /** 格式化任务信息 */
  function formatTask(task: MissionTask, showDetail = false): string {
    const statusMap = { active: '🟢进行中', ended: '🔴已结束', draft: '📝草稿' }
    const conditionMap = { manual: '管理员确认', count: '累计次数', keyword: '关键词触发', custom: '自定义条件' }
    
    let result = `【${task.id}】${task.title}\n`
    result += `状态：${statusMap[task.status] || task.status}\n`
    
    if (task.rewardAmount > 0) {
      result += `奖励：${task.rewardAmount} ${task.rewardCurrency}\n`
    } else {
      result += `奖励：${task.customReward}\n`
    }
    
    result += `已接取：${task.currentAcceptCount}人 | 已完成：${task.currentCompleteCount}人`
    
    if (task.maxAcceptCount > 0) {
      result += ` | 限${task.maxAcceptCount}人`
    }

    if (showDetail) {
      result += `\n\n📋 任务描述：\n${task.description}`
      result += `\n\n完成条件：${conditionMap[task.conditionType] || task.conditionType}`
      
      if (task.conditionType === 'count') {
        const params = JSON.parse(task.conditionParams || '{}')
        result += `（需完成 ${params.target || 1} 次）`
      }
      
      if (task.endTime) {
        result += `\n截止时间：${task.endTime.toLocaleString()}`
      }
    }

    return result
  }

  // ==================== 定时任务 ====================

  // 每5分钟检查任务结束条件
  ctx.setInterval(async () => {
    try {
      const activeTasks = await ctx.database.get('mission_task', { status: 'active' })
      for (const task of activeTasks) {
        await checkTaskEnd(task)
      }
    } catch (err) {
      logger.error('定时检查任务状态失败:', err)
    }
  }, 5 * 60 * 1000)

  // ==================== 图形化渲染辅助 ====================

  /** 检查是否可以使用图形化输出 */
  function canUseGraphics(): boolean {
    return config.enableGraphics && !!ctx.puppeteer
  }

  /** 渲染 HTML 为图片 */
  async function renderToImage(html: string, width = 520): Promise<h | null> {
    if (!ctx.puppeteer) return null
    try {
      const page = await ctx.puppeteer.page()
      await page.setContent(html, { waitUntil: 'networkidle0' })
      await page.setViewport({ width, height: 100, deviceScaleFactor: 2 })
      
      // 获取实际内容高度
      const bodyHandle = await page.$('body')
      const box = await bodyHandle?.boundingBox()
      const height = Math.ceil(box?.height || 600)
      
      await page.setViewport({ width, height, deviceScaleFactor: 2 })
      const screenshot = await page.screenshot({ type: 'png', fullPage: true })
      await page.close()
      
      return h.image(screenshot, 'image/png')
    } catch (err) {
      logger.error('渲染图片失败:', err)
      return null
    }
  }

  // ==================== 用户指令 ====================

  const cmd = ctx.command('mission', '任务系统')
    .alias('任务')
    .usage('使用 mission.help 查看所有子命令')

  // 查看任务列表
  cmd.subcommand('.list [page:number]', '查看任务列表')
    .alias('任务列表')
    .option('my', '-m 只看我接取的任务')
    .option('all', '-a 显示所有任务（包括已结束）')
    .option('text', '--text 强制使用文字输出')
    .action(async ({ session, options }, page = 1) => {
      const query: any = {}
      
      if (options.my) {
        // 查看我接取的任务
        const userId = session.userId
        const progresses = await ctx.database.get('mission_progress', {
          $or: [
            { userId, status: 'accepted' },
            { userId, status: 'completed' }
          ]
        })
        
        if (progresses.length === 0) {
          return '你还没有接取任何任务'
        }

        const taskIds = progresses.map(p => p.taskId)
        const tasks = await ctx.database.get('mission_task', { id: { $in: taskIds } })
        
        let result = '📋 我的任务：\n\n'
        for (const task of tasks) {
          const progress = progresses.find(p => p.taskId === task.id)
          const statusText = progress?.status === 'completed' ? '✅已完成' : '🔄进行中'
          result += `${formatTask(task)}\n我的状态：${statusText}\n\n`
        }
        return result
      }

      if (!options.all) {
        query.status = 'active'
      }

      const total = await ctx.database.select('mission_task').where(query).execute(row => $.count(row.id))
      const totalPages = Math.ceil(total / config.pageSize)
      
      if (total === 0) {
        return '暂无任务'
      }

      const tasks = await ctx.database.select('mission_task')
        .where(query)
        .orderBy('publishTime', 'desc')
        .limit(config.pageSize)
        .offset((page - 1) * config.pageSize)
        .execute()

      // 图形化输出
      if (canUseGraphics() && !options.text) {
        const listData: templates.TaskListData = {
          page,
          totalPages,
          tasks: tasks.map(task => {
            const status = templates.formatTaskStatus(task.status)
            return {
              id: task.id,
              title: task.title,
              statusClass: status.class as any,
              statusText: status.text,
              reward: templates.formatReward(task.rewardAmount, task.rewardCurrency, task.customReward),
              acceptCount: task.currentAcceptCount,
              maxAccept: task.maxAcceptCount,
              completeCount: task.currentCompleteCount,
            }
          })
        }
        
        const html = await templates.renderTaskList(listData)
        const img = await renderToImage(html)
        if (img) return img
      }

      // 文本输出
      let result = `📋 任务列表 (${page}/${totalPages})：\n\n`
      for (const task of tasks) {
        result += formatTask(task) + '\n\n'
      }
      result += `使用 mission.view <任务ID> 查看详情`

      return result
    })

  // 查看任务详情
  cmd.subcommand('.view <id:number>', '查看任务详情')
    .alias('查看任务')
    .option('text', '--text 强制使用文字输出')
    .action(async ({ session, options }, id) => {
      if (!id) return '请指定任务ID'
      
      const tasks = await ctx.database.get('mission_task', { id })
      if (tasks.length === 0) {
        return '任务不存在'
      }

      const task = tasks[0]

      // 查看用户是否已接取
      const progress = await ctx.database.get('mission_progress', { 
        taskId: id, 
        userId: session.userId 
      })

      const userProgress = progress.length > 0 ? progress[0] : null
      let currentProgress = 0
      let targetProgress = 1

      if (userProgress && task.conditionType === 'count') {
        const pData = JSON.parse(userProgress.progressData || '{}')
        const params = JSON.parse(task.conditionParams || '{}')
        currentProgress = pData.count || 0
        targetProgress = params.target || 1
      }

      // 图形化输出
      if (canUseGraphics() && !options.text) {
        const status = templates.formatTaskStatus(task.status)
        const detailData: templates.TaskDetailData = {
          task: {
            id: task.id,
            title: task.title,
            description: task.description,
            statusClass: status.class as any,
            statusText: status.text,
            publisher: task.isAdminTask ? '系统' : task.publisherId,
            publishTime: templates.formatDate(task.publishTime),
            endTime: task.endTime ? templates.formatDate(task.endTime) : null,
            reward: templates.formatReward(task.rewardAmount, task.rewardCurrency, task.customReward),
            rewardAmount: task.rewardAmount,
            acceptCount: task.currentAcceptCount,
            maxAccept: task.maxAcceptCount,
            completeCount: task.currentCompleteCount,
            maxComplete: 0,
            conditionType: task.conditionType,
            conditionDesc: templates.getConditionDesc(task.conditionType, task.conditionParams),
          },
          userProgress: userProgress ? {
            status: userProgress.status,
            statusText: userProgress.status === 'completed' ? '已完成' 
              : userProgress.status === 'rewarded' ? '已领奖' 
              : '进行中',
            current: currentProgress,
            target: targetProgress,
            percent: Math.floor(currentProgress / targetProgress * 100),
          } : null
        }
        
        const html = await templates.renderTaskDetail(detailData)
        const img = await renderToImage(html)
        if (img) return img
      }

      // 文本输出
      let result = formatTask(task, true)

      if (userProgress) {
        result += `\n\n你的状态：${userProgress.status === 'completed' ? '✅已完成' : userProgress.status === 'rewarded' ? '🎁已领奖' : '🔄进行中'}`
        
        if (task.conditionType === 'count') {
          result += `（进度：${currentProgress}/${targetProgress}）`
        }
      }

      return result
    })

  // 接取任务
  cmd.subcommand('.accept <id:number>', '接取任务')
    .alias('接取任务')
    .userFields(['id'])
    .action(async ({ session }, id) => {
      if (!id) return '请指定任务ID'

      const tasks = await ctx.database.get('mission_task', { id })
      if (tasks.length === 0) {
        return '任务不存在'
      }

      const task = tasks[0]

      if (task.status !== 'active') {
        return '该任务已结束，无法接取'
      }

      if (task.maxAcceptCount > 0 && task.currentAcceptCount >= task.maxAcceptCount) {
        return '该任务已达到最大接取人数'
      }

      // 检查是否已接取
      const existing = await ctx.database.get('mission_progress', { 
        taskId: id, 
        userId: session.userId 
      })

      if (existing.length > 0) {
        if (existing[0].status === 'abandoned') {
          // 重新接取
          await ctx.database.set('mission_progress', { id: existing[0].id }, {
            status: 'accepted',
            progressData: '{}',
            acceptTime: new Date(),
            completeTime: null
          })
        } else {
          return '你已经接取过该任务了'
        }
      } else {
        // 使用 session.user.id 获取数字类型的用户ID
        const uid = session.user?.id
        if (!uid || typeof uid !== 'number') {
          return '无法获取用户ID，请稍后重试'
        }

        await ctx.database.create('mission_progress', {
          taskId: id,
          userId: session.userId,
          uid,
          status: 'accepted',
          progressData: '{}',
          acceptTime: new Date(),
          completeTime: null
        })
      }

      // 更新任务接取人数
      await ctx.database.set('mission_task', { id }, {
        currentAcceptCount: task.currentAcceptCount + 1
      })

      // 检查是否应该结束
      await checkTaskEnd({ ...task, currentAcceptCount: task.currentAcceptCount + 1 })

      return `✅ 成功接取任务【${task.title}】\n${task.description}`
    })

  // 放弃任务
  cmd.subcommand('.abandon <id:number>', '放弃任务')
    .alias('放弃任务')
    .action(async ({ session }, id) => {
      if (!id) return '请指定任务ID'

      const progress = await ctx.database.get('mission_progress', { 
        taskId: id, 
        userId: session.userId,
        status: 'accepted'
      })

      if (progress.length === 0) {
        return '你没有接取该任务或已完成'
      }

      await ctx.database.set('mission_progress', { id: progress[0].id }, {
        status: 'abandoned'
      })

      // 更新任务接取人数
      const tasks = await ctx.database.get('mission_task', { id })
      if (tasks.length > 0) {
        await ctx.database.set('mission_task', { id }, {
          currentAcceptCount: Math.max(0, tasks[0].currentAcceptCount - 1)
        })
      }

      return '已放弃任务'
    })

  // 更新任务进度（用于count类型）
  cmd.subcommand('.progress <id:number> [count:number]', '更新任务进度')
    .alias('任务进度')
    .action(async ({ session }, id, count = 1) => {
      if (!id) return '请指定任务ID'

      const tasks = await ctx.database.get('mission_task', { id })
      if (tasks.length === 0) return '任务不存在'
      
      const task = tasks[0]
      if (task.conditionType !== 'count') {
        return '该任务不是计数类型'
      }

      const progress = await ctx.database.get('mission_progress', { 
        taskId: id, 
        userId: session.userId,
        status: 'accepted'
      })

      if (progress.length === 0) {
        return '你没有接取该任务'
      }

      const p = progress[0]
      const pData = JSON.parse(p.progressData || '{}')
      const params = JSON.parse(task.conditionParams || '{}')
      
      pData.count = (pData.count || 0) + count
      
      if (pData.count >= (params.target || 1)) {
        // 完成任务
        await ctx.database.set('mission_progress', { id: p.id }, {
          status: 'completed',
          progressData: JSON.stringify(pData),
          completeTime: new Date()
        })

        // 发放奖励
        const reward = await grantReward(task, p.uid)

        // 更新任务完成人数
        await ctx.database.set('mission_task', { id }, {
          currentCompleteCount: task.currentCompleteCount + 1
        })

        await ctx.database.set('mission_progress', { id: p.id }, { status: 'rewarded' })

        return `🎉 任务完成！\n${reward.message}`
      } else {
        await ctx.database.set('mission_progress', { id: p.id }, {
          progressData: JSON.stringify(pData)
        })
        return `进度更新：${pData.count}/${params.target || 1}`
      }
    })

  // 任务帮助/发布指引
  cmd.subcommand('.guide', '查看发布任务的帮助指引')
    .alias('任务帮助')
    .alias('发布指南')
    .option('text', '--text 强制使用文字输出')
    .action(async ({ options }) => {
      // 图形化输出
      if (canUseGraphics() && !options.text) {
        const guideData: templates.PublishGuideData = {
          baseFee: config.baseServiceFee,
          feeRate: config.rewardFeeRate,
          customRewardFee: config.customRewardFee,
          minFee: config.baseServiceFee,
          currency: config.currency,
          examples: [
            {
              title: '货币奖励任务',
              command: 'mission.publish -t "收集10个素材" -d "在森林采集10个木材" -r 100 -m 5',
              fee: calculateTotalFee(100, false, 5),
            },
            {
              title: '自定义奖励任务',
              command: 'mission.publish -t "帮忙画头像" -d "画一个可爱的头像" -c "定制称号" -m 1',
              fee: calculateTotalFee(0, true, 1),
            }
          ]
        }
        
        const html = await templates.renderPublishGuide(guideData)
        const img = await renderToImage(html, 560)
        if (img) return img
      }

      // 文本输出
      return `📖 任务发布指南

📝 基本参数：
  -t <标题>     任务标题（必需）
  -d <描述>     任务描述（必需）
  -r <数额>     货币奖励（与 -c 二选一）
  -c <奖励>     自定义奖励（与 -r 二选一）
  -m <人数>     最大接取人数（默认0=无限）

⚙️ 高级参数：
  --cond <类型>   完成条件 manual/count
  --target <数>   计数目标（count类型需要）
  --end <类型>    结束条件 time/acceptCount/completeCount/never
  --endval <值>   结束条件值（如 2h/1d/10）

💰 费用说明：
  基础手续费：${config.baseServiceFee} ${config.currency}
  奖励抽成：${config.rewardFeeRate}%
  自定义奖励额外费：${config.customRewardFee} ${config.currency}
  最低手续费：${config.baseServiceFee} ${config.currency}
  总费用 = 手续费 + 奖励押金 × 人数

📋 示例：
  mission.publish -t "采集任务" -d "收集10个木材" -r 100 -m 5
  mission.publish -t "绘画任务" -d "画个头像" -c "定制称号" -m 1`
    })

  // 用户发布任务（需审核）
  cmd.subcommand('.publish', '发布任务（需审核）')
    .alias('发布任务')
    .userFields(['id'])
    .option('title', '-t <title:string> 任务标题')
    .option('desc', '-d <desc:string> 任务描述')
    .option('reward', '-r <reward:number> 货币奖励数额')
    .option('custom', '-c <custom:string> 自定义奖励（与货币奖励二选一）')
    .option('max', '-m <max:number> 最大接取人数', { fallback: 0 })
    .option('condition', '--cond <condition:string> 完成条件类型(manual/count)', { fallback: 'manual' })
    .option('target', '--target <target:number> 计数目标（count类型需要）', { fallback: 1 })
    .option('endType', '--end <endType:string> 结束条件(time/acceptCount/completeCount/never)', { fallback: 'never' })
    .option('endValue', '--endval <endValue:string> 结束条件值')
    .action(async ({ session, options }) => {
      if (!config.allowUserPublish) {
        return '当前不允许用户发布任务'
      }

      if (!options.title || !options.desc) {
        return '请提供任务标题（-t）和描述（-d）'
      }

      if (!options.reward && !options.custom) {
        return '请指定货币奖励（-r）或自定义奖励（-c）'
      }

      const isCustomReward = !!options.custom
      const rewardAmount = options.reward || 0
      const maxAccept = options.max || 1 // 默认至少1人

      // 计算费用
      const serviceFee = calculateServiceFee(rewardAmount, isCustomReward)
      const totalFee = calculateTotalFee(rewardAmount, isCustomReward, maxAccept)

      // 使用 session.user.id 获取数字类型的用户ID
      const uid = session.user?.id
      if (!uid || typeof uid !== 'number') {
        return '无法获取用户ID，请稍后重试'
      }

      // 检查余额
      const balance = await getCashBalance(uid, config.currency)
      if (balance < totalFee) {
        return `余额不足！\n发布此任务需要：${totalFee.toFixed(2)} ${config.currency}\n（手续费 ${serviceFee.toFixed(2)} + 奖励押金 ${(totalFee - serviceFee).toFixed(2)}）\n当前余额：${balance.toFixed(2)}`
      }

      // 扣除费用
      const success = await changeCashBalance(uid, config.currency, -totalFee)
      if (!success) {
        return '扣费失败，请重试'
      }

      // 构建条件参数
      const conditionParams: any = {}
      if (options.condition === 'count') {
        conditionParams.target = options.target
      }

      const endConditionParams: any = {}
      if (options.endType === 'time' && options.endValue) {
        // 解析时间，支持 "2h" "1d" 格式
        const match = options.endValue.match(/^(\d+)([hdm])$/)
        if (match) {
          const value = parseInt(match[1])
          const unit = match[2]
          const ms = unit === 'h' ? value * 3600000 : unit === 'd' ? value * 86400000 : value * 60000
          endConditionParams.endTime = new Date(Date.now() + ms).toISOString()
        }
      } else if ((options.endType === 'acceptCount' || options.endType === 'completeCount') && options.endValue) {
        endConditionParams.count = parseInt(options.endValue)
      }

      // 创建待审核任务
      await ctx.database.create('mission_pending', {
        publisherId: session.userId,
        publisherUid: uid,
        title: options.title,
        description: options.desc,
        rewardAmount,
        rewardCurrency: config.currency,
        customReward: options.custom || '',
        conditionType: options.condition as ConditionType,
        conditionParams: JSON.stringify(conditionParams),
        endConditionType: options.endType as EndConditionType,
        endConditionParams: JSON.stringify(endConditionParams),
        maxAcceptCount: maxAccept,
        paidFee: totalFee,
        serviceFee,
        reviewStatus: 'pending',
        reviewNote: '',
        modifiedFee: null,
        awaitingConfirm: false,
        submitTime: new Date(),
        reviewTime: null
      })

      return `✅ 任务提交成功，等待管理员审核\n\n` +
        `标题：${options.title}\n` +
        `奖励：${isCustomReward ? options.custom : `${rewardAmount} ${config.currency}`}\n` +
        `已扣除：${totalFee.toFixed(2)} ${config.currency}（手续费 ${serviceFee.toFixed(2)} + 押金 ${(totalFee - serviceFee).toFixed(2)}）\n\n` +
        `审核通过后任务将自动发布，拒绝后押金将退还（手续费不退）`
    })

  // 查看我提交的待审核任务
  cmd.subcommand('.pending', '查看我的待审核任务')
    .alias('待审核')
    .action(async ({ session }) => {
      const pendings = await ctx.database.get('mission_pending', {
        $or: [
          { publisherId: session.userId, reviewStatus: 'pending' },
          { publisherId: session.userId, reviewStatus: 'modified' }
        ]
      })

      if (pendings.length === 0) {
        return '没有待处理的任务'
      }

      let result = '📝 我的待审核任务：\n\n'
      for (const p of pendings) {
        result += `【${p.id}】${p.title}\n`
        result += `状态：${p.reviewStatus === 'pending' ? '⏳待审核' : '✏️待确认修改'}\n`
        
        if (p.awaitingConfirm && p.modifiedFee !== null) {
          result += `管理员建议手续费：${p.modifiedFee} ${config.currency}\n`
          result += `审核备注：${p.reviewNote}\n`
          result += `使用 mission.confirm ${p.id} 确认 / mission.reject ${p.id} 拒绝\n`
        }
        result += '\n'
      }

      return result
    })

  // 确认管理员修改
  cmd.subcommand('.confirm <id:number>', '确认管理员修改的任务')
    .action(async ({ session }, id) => {
      if (!id) return '请指定任务ID'

      const pendings = await ctx.database.get('mission_pending', { 
        id,
        publisherId: session.userId,
        awaitingConfirm: true
      })

      if (pendings.length === 0) {
        return '没有找到需要确认的任务'
      }

      const pending = pendings[0]
      
      // 计算差价
      if (pending.modifiedFee !== null && pending.modifiedFee > pending.paidFee) {
        const diff = pending.modifiedFee - pending.paidFee
        const balance = await getCashBalance(pending.publisherUid, config.currency)
        
        if (balance < diff) {
          return `余额不足，需要补交 ${diff.toFixed(2)} ${config.currency}`
        }
        
        await changeCashBalance(pending.publisherUid, config.currency, -diff)
      } else if (pending.modifiedFee !== null && pending.modifiedFee < pending.paidFee) {
        const refund = pending.paidFee - pending.modifiedFee
        await changeCashBalance(pending.publisherUid, config.currency, refund)
      }

      // 发布任务
      const endParams = JSON.parse(pending.endConditionParams || '{}')
      
      await ctx.database.create('mission_task', {
        title: pending.title,
        description: pending.description,
        publisherId: pending.publisherId,
        publisherUid: pending.publisherUid,
        isAdminTask: false,
        status: 'active',
        rewardAmount: pending.rewardAmount,
        rewardCurrency: pending.rewardCurrency,
        customReward: pending.customReward,
        conditionType: pending.conditionType,
        conditionParams: pending.conditionParams,
        endConditionType: pending.endConditionType,
        endConditionParams: pending.endConditionParams,
        maxAcceptCount: pending.maxAcceptCount,
        currentAcceptCount: 0,
        currentCompleteCount: 0,
        publishTime: new Date(),
        endTime: endParams.endTime ? new Date(endParams.endTime) : null,
        createdAt: new Date()
      })

      // 删除待审核记录
      await ctx.database.remove('mission_pending', { id })

      return '✅ 任务已发布！'
    })

  // 拒绝管理员修改（撤回任务）
  cmd.subcommand('.cancel <id:number>', '撤回待审核任务')
    .action(async ({ session }, id) => {
      if (!id) return '请指定任务ID'

      const pendings = await ctx.database.get('mission_pending', { 
        id,
        publisherId: session.userId
      })

      if (pendings.length === 0) {
        return '没有找到该任务'
      }

      const pending = pendings[0]
      
      // 退还押金（手续费不退）
      const refund = pending.paidFee - pending.serviceFee
      if (refund > 0) {
        await changeCashBalance(pending.publisherUid, config.currency, refund)
      }

      await ctx.database.remove('mission_pending', { id })

      return `已撤回任务，退还押金 ${refund.toFixed(2)} ${config.currency}（手续费 ${pending.serviceFee.toFixed(2)} 不退还）`
    })

  // ==================== 管理员指令 ====================

  const adminCmd = ctx.command('mission.admin', '任务管理（管理员）')
    .alias('任务管理')
    .userFields(['authority'])
    .before(({ session }) => {
      if (session.user?.authority < 3) {
        return '权限不足'
      }
    })

  // 管理员发布任务
  adminCmd.subcommand('.publish', '管理员发布任务')
    .userFields(['id'])
    .option('title', '-t <title:string> 任务标题')
    .option('desc', '-d <desc:string> 任务描述')
    .option('reward', '-r <reward:number> 货币奖励数额')
    .option('custom', '-c <custom:string> 自定义奖励')
    .option('max', '-m <max:number> 最大接取人数', { fallback: 0 })
    .option('condition', '--cond <condition:string> 完成条件类型', { fallback: 'manual' })
    .option('target', '--target <target:number> 计数目标', { fallback: 1 })
    .option('endType', '--end <endType:string> 结束条件', { fallback: 'never' })
    .option('endValue', '--endval <endValue:string> 结束条件值')
    .action(async ({ session, options }) => {
      if (!options.title || !options.desc) {
        return '请提供任务标题和描述'
      }

      if (!options.reward && !options.custom) {
        return '请指定货币奖励或自定义奖励'
      }

      const conditionParams: any = {}
      if (options.condition === 'count') {
        conditionParams.target = options.target
      }

      const endConditionParams: any = {}
      let endTime: Date | null = null
      
      if (options.endType === 'time' && options.endValue) {
        const match = options.endValue.match(/^(\d+)([hdm])$/)
        if (match) {
          const value = parseInt(match[1])
          const unit = match[2]
          const ms = unit === 'h' ? value * 3600000 : unit === 'd' ? value * 86400000 : value * 60000
          endTime = new Date(Date.now() + ms)
          endConditionParams.endTime = endTime.toISOString()
        }
      } else if ((options.endType === 'acceptCount' || options.endType === 'completeCount') && options.endValue) {
        endConditionParams.count = parseInt(options.endValue)
      }

      // 使用 session.user.id 获取数字类型的用户ID
      const uid = session.user?.id
      if (!uid || typeof uid !== 'number') {
        return '无法获取用户ID，请稍后重试'
      }

      await ctx.database.create('mission_task', {
        title: options.title,
        description: options.desc,
        publisherId: session.userId,
        publisherUid: uid,
        isAdminTask: true,
        status: 'active',
        rewardAmount: options.reward || 0,
        rewardCurrency: config.currency,
        customReward: options.custom || '',
        conditionType: options.condition as ConditionType,
        conditionParams: JSON.stringify(conditionParams),
        endConditionType: options.endType as EndConditionType,
        endConditionParams: JSON.stringify(endConditionParams),
        maxAcceptCount: options.max,
        currentAcceptCount: 0,
        currentCompleteCount: 0,
        publishTime: new Date(),
        endTime,
        createdAt: new Date()
      })

      return `✅ 任务【${options.title}】已发布`
    })

  // 查看待审核任务
  adminCmd.subcommand('.review', '查看待审核任务列表')
    .option('text', '--text 强制使用文字输出')
    .action(async ({ options }) => {
      const pendings = await ctx.database.get('mission_pending', { 
        reviewStatus: 'pending'
      })

      if (pendings.length === 0) {
        return '没有待审核的任务'
      }

      // 图形化输出
      if (canUseGraphics() && !options.text) {
        const panelData: templates.ReviewPanelData = {
          tasks: pendings.map(p => ({
            id: p.id,
            title: p.title,
            description: p.description,
            publisher: p.publisherId,
            reward: templates.formatReward(p.rewardAmount, p.rewardCurrency, p.customReward),
            serviceFee: p.serviceFee,
            paidFee: p.paidFee,
            submitTime: templates.formatDate(p.submitTime),
            currency: p.rewardCurrency,
          }))
        }
        
        const html = await templates.renderReviewPanel(panelData)
        const img = await renderToImage(html, 580)
        if (img) return img
      }

      // 文本输出
      let result = '📋 待审核任务：\n\n'
      for (const p of pendings) {
        result += `【${p.id}】${p.title}\n`
        result += `发布者：${p.publisherId}\n`
        result += `奖励：${p.rewardAmount > 0 ? `${p.rewardAmount} ${p.rewardCurrency}` : p.customReward}\n`
        result += `手续费：${p.serviceFee.toFixed(2)} | 已付：${p.paidFee.toFixed(2)}\n`
        result += `提交时间：${p.submitTime.toLocaleString()}\n\n`
      }
      result += '使用 mission.admin.approve/reject/modify <id> 进行审核'

      return result
    })

  // 同意发布
  adminCmd.subcommand('.approve <id:number>', '同意发布任务')
    .option('note', '-n <note:string> 审核备注')
    .action(async ({ options }, id) => {
      if (!id) return '请指定任务ID'

      const pendings = await ctx.database.get('mission_pending', { id, reviewStatus: 'pending' })
      if (pendings.length === 0) {
        return '没有找到该待审核任务'
      }

      const pending = pendings[0]
      const endParams = JSON.parse(pending.endConditionParams || '{}')

      // 创建任务
      await ctx.database.create('mission_task', {
        title: pending.title,
        description: pending.description,
        publisherId: pending.publisherId,
        publisherUid: pending.publisherUid,
        isAdminTask: false,
        status: 'active',
        rewardAmount: pending.rewardAmount,
        rewardCurrency: pending.rewardCurrency,
        customReward: pending.customReward,
        conditionType: pending.conditionType,
        conditionParams: pending.conditionParams,
        endConditionType: pending.endConditionType,
        endConditionParams: pending.endConditionParams,
        maxAcceptCount: pending.maxAcceptCount,
        currentAcceptCount: 0,
        currentCompleteCount: 0,
        publishTime: new Date(),
        endTime: endParams.endTime ? new Date(endParams.endTime) : null,
        createdAt: new Date()
      })

      // 删除待审核记录
      await ctx.database.remove('mission_pending', { id })

      return `✅ 已同意发布任务【${pending.title}】`
    })

  // 拒绝发布
  adminCmd.subcommand('.reject <id:number>', '拒绝发布任务')
    .option('note', '-n <note:string> 拒绝原因')
    .action(async ({ options }, id) => {
      if (!id) return '请指定任务ID'

      const pendings = await ctx.database.get('mission_pending', { id, reviewStatus: 'pending' })
      if (pendings.length === 0) {
        return '没有找到该待审核任务'
      }

      const pending = pendings[0]

      // 退还押金（手续费不退）
      const refund = pending.paidFee - pending.serviceFee
      if (refund > 0) {
        await changeCashBalance(pending.publisherUid, pending.rewardCurrency, refund)
      }

      // 更新状态
      await ctx.database.set('mission_pending', { id }, {
        reviewStatus: 'rejected',
        reviewNote: options.note,
        reviewTime: new Date()
      })

      return `❌ 已拒绝任务【${pending.title}】\n退还押金：${refund.toFixed(2)} ${pending.rewardCurrency}\n原因：${options.note}`
    })

  // 修改后待用户确认
  adminCmd.subcommand('.modify <id:number>', '修改任务（待用户确认）')
    .option('fee', '-f <fee:number> 修改手续费')
    .option('note', '-n <note:string> 修改说明')
    .action(async ({ options }, id) => {
      if (!id) return '请指定任务ID'

      const pendings = await ctx.database.get('mission_pending', { id, reviewStatus: 'pending' })
      if (pendings.length === 0) {
        return '没有找到该待审核任务'
      }

      const pending = pendings[0]

      await ctx.database.set('mission_pending', { id }, {
        reviewStatus: 'modified',
        modifiedFee: options.fee ?? pending.serviceFee,
        reviewNote: options.note,
        awaitingConfirm: true,
        reviewTime: new Date()
      })

      return `✏️ 已发送修改请求给用户\n新手续费：${options.fee ?? pending.serviceFee} ${pending.rewardCurrency}\n说明：${options.note}`
    })

  // 手动结束任务
  adminCmd.subcommand('.end <id:number>', '手动结束任务')
    .action(async (_, id) => {
      if (!id) return '请指定任务ID'

      const tasks = await ctx.database.get('mission_task', { id })
      if (tasks.length === 0) return '任务不存在'

      await ctx.database.set('mission_task', { id }, { status: 'ended' })

      return `✅ 任务【${tasks[0].title}】已结束`
    })

  // 手动确认用户完成任务
  adminCmd.subcommand('.complete <taskId:number> <userId:string>', '确认用户完成任务')
    .action(async (_, taskId, userId) => {
      if (!taskId || !userId) return '请指定任务ID和用户ID'

      const tasks = await ctx.database.get('mission_task', { id: taskId })
      if (tasks.length === 0) return '任务不存在'
      const task = tasks[0]

      const progress = await ctx.database.get('mission_progress', { 
        taskId, 
        userId,
        status: 'accepted'
      })

      if (progress.length === 0) {
        return '该用户未接取此任务或已完成'
      }

      const p = progress[0]

      // 更新进度
      await ctx.database.set('mission_progress', { id: p.id }, {
        status: 'completed',
        completeTime: new Date()
      })

      // 发放奖励
      const reward = await grantReward(task, p.uid)

      // 更新任务完成人数
      await ctx.database.set('mission_task', { id: taskId }, {
        currentCompleteCount: task.currentCompleteCount + 1
      })

      await ctx.database.set('mission_progress', { id: p.id }, { status: 'rewarded' })

      // 检查是否应该结束
      await checkTaskEnd({ ...task, currentCompleteCount: task.currentCompleteCount + 1 })

      return `✅ 已确认用户 ${userId} 完成任务【${task.title}】\n${reward.message}`
    })

  // 删除任务
  adminCmd.subcommand('.delete <id:number>', '删除任务')
    .option('refund', '-r 退还发布者押金')
    .action(async ({ options }, id) => {
      if (!id) return '请指定任务ID'

      const tasks = await ctx.database.get('mission_task', { id })
      if (tasks.length === 0) return '任务不存在'

      const task = tasks[0]

      if (options.refund && !task.isAdminTask && task.rewardAmount > 0) {
        // 计算并退还剩余押金
        const remainingReward = task.rewardAmount * (task.maxAcceptCount - task.currentCompleteCount)
        if (remainingReward > 0) {
          await changeCashBalance(task.publisherUid, task.rewardCurrency, remainingReward)
        }
      }

      // 删除相关进度记录
      await ctx.database.remove('mission_progress', { taskId: id })
      // 删除任务
      await ctx.database.remove('mission_task', { id })

      return `✅ 已删除任务【${task.title}】${options.refund ? '（已退还押金）' : ''}`
    })
}

// 导入聚合函数
import { $ } from 'koishi'

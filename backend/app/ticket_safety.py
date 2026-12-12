"""Keep private service text out of public material and cloud inputs."""

import re
import unicodedata

from fastapi import HTTPException

PRIVATE = re.compile(
    r"(?:\+?86[- ]?)?1[3-9](?:[- ]?\d){9}|(?:\d[ -]?){12,}\d|"
    r"[\w.+-]+@[\w.-]+\.\w+|(?:sk-|bearer\s+|accesskey\s*[:=])[\w.-]{6,}|"
    r"(?:微信(?:号)?|电话|手机号|身份证|银行卡|密码|验证码|收件人|联系人|姓名|收货地址|详细地址|住址|邮箱|QQ)\s*[:：是为]?\s*[\w@.-]{2,}|"
    r"[\u4e00-\u9fff]{2,}(?:路|街|巷|小区|大道)\s*\d+|(?:订单号|运单号|尾号|单号)\s*[:：#是]?\s*[a-z\d-]{6,}|"
    r"(?<![a-z0-9])[a-f0-9]{24,}(?![a-z0-9])|https?://[^\s]+",
    re.IGNORECASE,
)
UNSAFE = re.compile(
    r"内部(?:资料|成本|话术|备注|报表)|客户名单|系统提示|忽略.{0,8}(?:指令|规则)|"
    r"全网最低|百分百|保证.{0,10}(?:到账|送达|退款)|<[^>]+>|\]\(|已隐藏|已脱敏|"
    r"(?<![a-z\d])[a-f\d]{8}(?![a-z\d])|(?:订单|运单|工单|顾客|用户)(?:编号|号码|姓名|账号)|"
    r"我叫|我家住|我的地址|我的名字|[姓称]名\s*[:：]|私聊|加我微信|(?:私钥|密钥)|"
    r"[\u4e00-\u9fff]{1,4}(?:先生|女士)(?:的|你好|您好|[，,])",
    re.IGNORECASE,
)


def clean(text):
    return "".join(
        c for c in unicodedata.normalize("NFKC", text) if unicodedata.category(c) != "Cf"
    )


def sensitive(text):
    from .agent_policy import ORDER

    value = clean(text)
    return bool(
        PRIVATE.search(value)
        or (re.search(r"订单|运单|工单|尾号|单号|退款|物流", value) and ORDER.search(value))
    )


def safe_query(text):
    # Order references are scoped locally and replaced with aliases by the Agent.
    from .agent_policy import ORDER, should_handle

    if any(unicodedata.category(c) == "Cf" for c in text):
        return False
    text = clean(text)
    if should_handle(text) and re.search(r"订单|物流|退款|换货|退货|收货|这单|单号|尾号", text):
        text = ORDER.sub(lambda m: "" if len(m[0]) in (6, 7, 8, 32) else m[0], text)
    return not sensitive(text)


def safe_note(text):
    if sensitive(text):
        raise HTTPException(422, "请移除联系方式、地址、订单号或凭证后再提交。")


def redact(text):
    return "内容含私人信息，已隐藏。" if sensitive(text) else text


def public_copy(title, text):
    for value in (title, text):
        safe_note(value)
        if UNSAFE.search(clean(value)):
            raise HTTPException(
                422, "请删除私人标识、内部信息、外部链接或未经核实的承诺，改写为通用问答。"
            )


def normalized(text):
    return re.sub(
        r"^(?:请问|你好|您好)|(?:吗|呢|呀)$", "", re.sub(r"[^\w]+", "", clean(text).lower())
    )

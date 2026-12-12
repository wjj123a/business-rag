# 第一期交易接口

第四阶段新增[工单、问答反馈、知识审核和退换货接口](ticket-loop.md)。有售后记录时，确认收货要按订单返回的收货版本携带对应的 case_id 查询参数，版本过期请刷新订单。

所有路径带 /api。金额均为整数分，时间为 ISO UTC，错误沿用 FastAPI detail。JSON 字段如下，列表直接返回数组。顾客使用独立 Bearer JWT，商家沿用原认证。演示固定新人优惠为首单商品满 199 元减 20 元，免运费。取消和全额退款不计有效订单。该优惠与内部知识库的会员日示例分开计算。

## 顾客端 /store/{code}

- GET 空路径返回 {id,code,name}，主店 code=main，前台展示星禾户外。GET /products 返回 Product[]，GET /products/{id} 返回 Product。前端本地筛选排序。Product 为 {id,code,name,category,description,image,active,variants:Variant[]}，Variant 为 {id,sku,label,price,stock}。图片路径 /store-media/01.webp 到 /store-media/30.webp。分类为 户外背包、户外服饰、露营装备、户外鞋履、户外配件。
- POST /register、/login 输入 {username,password}，返回 {token,user:{id,username}}。用户名 1–80 字，字母、汉字、数字及 . @ _ -，新密码 8–128 字。GET /me 返回 {id,username}。
- GET /cart 返回 CartLine[]，每项 {product:Product,variant_id,quantity}。PUT /cart/{variant_id} 输入 {quantity} 设置绝对数量 0–20，0 删除，返回更新后购物车。下架商品仍能从购物车移除。
- POST /quote 输入 {items:[{variant_id,quantity}],use_coupon:boolean}，返回 {subtotal,discount,total,coupon_available:boolean}。可直接购买，也可勾选购物车，1–30 个不同规格。POST /orders 在报价输入上增加 {recipient,address,request_key,expected_total,from_cart:boolean}，返回 Order。收件人 1–40 字、模拟地址 1–160 字、请求键使用随机 UUID。总额变化返回 409 需重新报价。
- GET /orders 返回 Order[]，GET /orders/{id} 返回 Order。POST /orders/{id}/{action} 其中 action 为 pay、cancel、refund、receive，返回 Order。下单扣库存，取消或未发货退款归还。付款期限为 30 分钟，超时后由 Worker 扫描并取消。状态 pending → paid → shipped → completed，另有 cancelled、refunded。
- Order 为 {id,status,created_at,subtotal,discount,total,recipient,address,items:[{name,sku,label,image,price,quantity}],events:[{status,created_at,note}]}。事件从早到晚，订单从新到旧。

## 商家端 /merchant/{shop_id}

从现有 KB 选择器取 shop_id。仅本空间管理员可用。GET 空路径返回 {id,code,name}。GET /products 返回全部 Product[]。PATCH /products/{id} 接受可选 {active,name,description,variants:[{id,price?,stock?,expected_stock?}]}，只写传入字段。后台修改库存时带上读取时的 expected_stock，若库存已变化返回 409，重新读取后再提交，返回 Product。GET /orders 返回本店 Order[]。POST /orders/{id}/ship 将已付款订单模拟发货，返回 Order。前台地址为 /shop/{code}，商家入口 /admin。

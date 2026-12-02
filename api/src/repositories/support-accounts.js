export async function searchSupportAccounts(db,{search,page}) {
  const result=await db.query(`SELECT a.id,a.email,a.role,s.state,s.expires_at,e.enabled FROM accounts a LEFT JOIN subscriptions s ON s.account_id=a.id LEFT JOIN entitlements e ON e.account_id=a.id WHERE $1='' OR a.email ILIKE '%'||$1||'%' ORDER BY a.email LIMIT 21 OFFSET $2`,[search,(page-1)*20])
  return {items:result.rows.slice(0,20),next:result.rows.length>20,page}
}

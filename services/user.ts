import request from '../request';
import { getRefreshToken } from '../utils/authStorage';

export interface UserInfo {
  id: number,
  username: string,
  signature: string,
  avatar: string,
}

export interface UpdatePasswordParams {
  oldPassword: string;
  newPassword: string;
}

export interface UpdateAvatarParams {
  avatar: string;
}

export interface UserSession {
  id: number;
  jti: string | null;
  device: string | null;
  ip: string | null;
  expires_at: string;
  created_at: string;
  revoked: number;
}

export interface GetSessionsResponse {
  code: number;
  msg?: string;
  data: {
    sessions: UserSession[];
  } | null;
}

export interface LogoutAllResponse {
  code: number;
  msg?: string;
  data: {
    revoked: number;
  } | null;
}

// 获取用户信息
export const getUserInfo = async (): Promise<{ data: UserInfo }> => {
  return request('/api/user/get_userinfo', {
    method: 'GET',
  });
};

// 更新密码
export const updatePassword = async (params: UpdatePasswordParams): Promise<{ msg: string, code: number }> => {
  return request('/api/user/modify_pass', {
    method: 'POST',
    body: JSON.stringify(params),
  });
};

// 更新头像
export const updateAvatar = async (params: UpdateAvatarParams): Promise<{ msg: string, code: number }> => {
  return request('/api/user/edit_userinfo', {
    method: 'POST',
    body: JSON.stringify(params),
  });
};

// 上传头像图片
export const uploadAvatar = async (uri: string): Promise<{ code: number, msg: string, data: { url: string } | null }> => {
  const formData = new FormData();
  const filename = uri.split('/').pop() || 'avatar.jpg';
  const match = /\.(\w+)$/.exec(filename);
  const type = match ? `image/${match[1]}` : 'image/jpeg';
  
  formData.append('avatar', {
    uri: uri,
    name: filename,
    type: type,
  } as any);

  return request('/api/user/upload/avatar', {
    method: 'POST',
    headers: {
      'Content-Type': 'multipart/form-data',
    },
    body: formData,
  });
};

// 获取当前有效登录设备列表
export const getSessions = async (): Promise<GetSessionsResponse> => {
  return request('/api/user/sessions', {
    method: 'GET',
  });
};

// 撤销（下线）指定会话
export const revokeSession = async (id: number): Promise<{ code: number; msg?: string }> => {
  return request('/api/user/sessions/revoke', {
    method: 'POST',
    body: JSON.stringify({ id }),
  });
};

// 退出当前设备登录（通知服务端撤销当前 token）
export const logout = async (): Promise<{ code: number; msg?: string }> => {
  const refreshToken = await getRefreshToken();
  return request('/api/user/logout', {
    method: 'POST',
    ...(refreshToken ? { body: JSON.stringify({ refreshToken }) } : {}),
    // 离线/弱网时不长时间阻塞本地退出流程
    timeout: 5000,
  });
};

// 全端下线（撤销本人全部会话，含当前设备）
export const logoutAll = async (): Promise<LogoutAllResponse> => {
  const refreshToken = await getRefreshToken();
  return request('/api/user/logout/all', {
    method: 'POST',
    ...(refreshToken ? { body: JSON.stringify({ refreshToken }) } : {}),
  });
};
